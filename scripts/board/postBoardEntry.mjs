import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The one coordination board (owner ruling 2026-11-18, "Board hygiene"). */
export const BOARD_PATH = '.project/plans/2026-10-26-implementation/BOARD.md';
/** The Lane 12 handoff board: a read-only archive since 2026-11-18. */
export const ARCHIVED_BOARD_PATH = '.project/reviews/2026-10-02-lane12-replan/HANDOFF-OTHER-PROGRAMS.md';
const CHARTER_PATH = path.join(path.dirname(BOARD_PATH), 'CHARTER.md');
const ACTIVE_LEADS_PATH = path.join(path.dirname(BOARD_PATH), 'ACTIVE-LEADS.md');
const LIVE_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const DEFAULT_ORCHESTRATOR = 'P03 ORCH';
const actionAddressee = entry => entry.role === 'act' && !isAllLeads(entry);
const liveNameKey = name => name.trim().toLowerCase();
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
/** The canonical board in the checkout that holds this script. */
export const defaultBoard = path.join(repoRoot, BOARD_PATH);
const defaultSlots = path.join(path.dirname(defaultBoard), 'SLOTS.md');
// Keep an hour of prior board versions at the observed Dec 7 peak of
// 117 posts in a rolling hour, rounded up to 120.
const PRE_REPLACE_VERSIONS = 120;

function refuseArchivedBoard(board) {
  const archived = path.sep + path.normalize(ARCHIVED_BOARD_PATH);
  if (path.resolve(board).endsWith(archived)) {
    throw new Error(`This board is a read-only archive since 2026-11-18; post to ${BOARD_PATH}`);
  }
}

/** One board heading: `### <UTC> — SENDER → ADDRESSEES — TYPE — subject`. */
export function parseBoardHeading(heading) {
  const match = /^### .*? — (.+?) → (.+?) — ([^—]+?) — (.*)$/.exec(heading);
  if (!match) return undefined;
  const [, sender, to, kind, subject] = match;
  return { sender: sender.trim(), to, entries: addresseeEntries(to), kind, subject };
}

function createBoardParser(continuation, includeBody) {
  let entry;
  let leadingLines;
  let { fence, comment = false } = continuation;
  const takeEntry = () => {
    if (leadingLines) entry.affects = readBoardAffects(leadingLines);
    leadingLines = undefined;
    const complete = entry;
    entry = undefined;
    return complete;
  };
  return {
    push(line) {
      if (leadingLines && leadingLines.length < 3) leadingLines.push(line);
      if (fence) {
        const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(line)?.[1];
        if (close?.[0] === fence[0] && close.length >= fence.length) fence = null;
        return;
      }
      if (comment || line.includes('<!--')) {
        for (const marker of line.matchAll(/<!--|-->/gu)) comment = marker[0] === '<!--';
        return;
      }
      fence = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
      if (fence) return;
      if (line.startsWith('### ')) {
        const previous = takeEntry();
        const parsed = parseBoardHeading(line);
        if (parsed) {
          entry = { heading: line, ...parsed };
          if (includeBody) entry.body = [];
          if (isBoardBroadcast(entry)) leadingLines = [];
        }
        return previous;
      }
      entry?.body?.push(line);
    },
    finish() {
      Object.assign(continuation, { fence, comment });
      return takeEntry();
    },
  };
}

function* boardEntries(content, continuation = {}, includeBody = true) {
  const parser = createBoardParser(continuation, includeBody);
  for (let start = 0; start <= content.length;) {
    const newline = content.indexOf('\n', start);
    const end = newline < 0 ? content.length : newline;
    const entry = parser.push(content.slice(start, lineEnd(content, start, newline, end)));
    if (entry) yield entry;
    start = end + 1;
  }
  const last = parser.finish();
  if (last) yield last;
}

const lineEnd = (content, start, newline, end) => newline > start && content[newline - 1] === '\r' ? end - 1 : end;

/** Decode only one chunk and an unfinished line at a time, using the writer's Markdown parser. */
export async function* readBoardHeadingChunks(chunks) {
  const parser = createBoardParser({}, false);
  const decoder = new StringDecoder('utf8');
  let tail = '';
  for await (const chunk of chunks) {
    const content = tail + decoder.write(chunk);
    let start = 0;
    for (let newline; (newline = content.indexOf('\n', start)) !== -1; start = newline + 1) {
      const entry = parser.push(content.slice(start, lineEnd(content, start, newline, newline)));
      if (entry) yield entry;
    }
    tail = content.slice(start);
  }
  const previous = parser.push(tail + decoder.end());
  if (previous) yield previous;
  const last = parser.finish();
  if (last) yield last;
}

export function readBoardEntries(content, continuation) {
  return [...boardEntries(content, continuation)];
}

export function readBoardHeadings(content, continuation) {
  return [...boardEntries(content, continuation, false)];
}

function readBoardAffects(leadingLines) {
  return /^\s*affects:\s*(.+)$/im.exec(leadingLines.join('\n').split(/^### /m)[0])?.[1].toLowerCase();
}

/** The owning lane marks a full cut explicitly. Board prose is advisory. */
export function readBoardGreenPointer(content) {
  for (const { sender, kind, body, subject } of readBoardEntries(content)) {
    if (sender !== 'Systemic' || kind !== 'RULING') continue;
    const revisions = body.flatMap(line => {
      const revision = /^green-pointer: ([0-9a-f]{40})$/u.exec(line)?.[1];
      return revision ? [revision] : [];
    });
    if (revisions.length === 1) return { revision: revisions[0], subject };
  }
  return null;
}

/** Comma-separated addressees, keeping parenthesized lists whole. Each entry designates its
 * exact text, its base name without a trailing parenthetical, and any comma-separated members. */
export function addresseeEntries(to) {
  const raws = [];
  let depth = 0;
  let current = '';
  for (const character of to) {
    if (character === '(') depth += 1;
    if (character === ')') depth = Math.max(0, depth - 1);
    if (character === ',' && depth === 0) { raws.push(current); current = ''; } else current += character;
  }
  raws.push(current);
  return raws.map((raw) => raw.trim()).filter(Boolean).map((raw) => {
    const list = /^(.*?)\s*\(([^()]*)\)$/.exec(raw);
    const members = list?.[2].includes(',') ? list[2].split(',').map((name) => name.trim()).filter(Boolean) : [];
    const base = list ? list[1] : raw;
    const role = list?.[2].toLowerCase();
    return { raw, base, members, names: new Set([raw, base, ...members]), role: role === 'act' || role === 'info' ? role : undefined };
  });
}

export const isAllLeads = entry => (entry.role ? entry.base : entry.raw).toLowerCase() === 'all leads';
export const isBoardBroadcast = ({ entries, kind }) =>
  ['RULING', 'URGENT', 'HOLD'].includes(kind) && entries.some(isAllLeads);
const nameKey = (name) => name.replace(/\s*\([^()]*\)$/, '').replace(/\/.*$/, '').trim().toLowerCase();

function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length];
}

function closestNames(name, candidates, onlySimilar = true) {
  const key = nameKey(name);
  const ranked = [];
  for (const candidate of candidates) {
    const other = nameKey(candidate);
    if (!other) continue;
    const [shorter, longer] = other.length < key.length ? [other, key] : [key, other];
    // A truncated name (`04S-WIRING`) ranks before typos; a short fragment suggests nothing.
    const distance = shorter.length >= 5 && longer.includes(shorter) ? (longer.length - shorter.length) / 100 : editDistance(key, other);
    if (!onlySimilar || distance <= Math.max(2, Math.floor(key.length / 3))) ranked.push([distance, candidate]);
  }
  return ranked.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1])).slice(0, 3).map(([, candidate]) => candidate);
}

/** Report surfaces, at fixed depths only: a post must never walk scratch trees (pnpm stores,
 * isolated homes, checkout copies) under a lane folder or plan (2d48bf60bbc took ~7 min a post).
 * Reports: .project/tmp/*.md, .project/tmp/p03-perf-areas/*.md, .project/plans/<plan>/lanes/*.md
 * and .project/plans/<plan>/<sub>/lanes/*.md. Names also come from .project/tmp lane folders and
 * .project/plans/<plan>/briefs/* file names. */
export async function listReportSurfaces(repo = repoRoot) {
  const list = async (directory) => {
    try { return await fs.readdir(directory, { withFileTypes: true }); }
    catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code)) return []; throw error; }
  };
  const tmp = path.join(repo, '.project', 'tmp');
  const plans = path.join(repo, '.project', 'plans');
  const reports = [];
  const names = [];
  const markdown = (directory, entries) => entries.filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => path.join(directory, entry.name));
  const tmpEntries = await list(tmp);
  reports.push(...markdown(tmp, tmpEntries));
  names.push(...tmpEntries.filter((entry) => entry.isDirectory()).map((entry) => entry.name));
  const perfAreas = path.join(tmp, 'p03-perf-areas');
  reports.push(...markdown(perfAreas, await list(perfAreas)));
  const perfLanes = path.join(perfAreas, 'lanes');
  reports.push(...markdown(perfLanes, await list(perfLanes)));
  const planDirectories = (await list(plans)).filter((entry) => entry.isDirectory()).map((entry) => path.join(plans, entry.name));
  await Promise.all(planDirectories.map(async (plan) => {
    const entries = await list(plan);
    const subdirectories = entries.filter((entry) => entry.isDirectory());
    const lanes = path.join(plan, 'lanes');
    const briefs = path.join(plan, 'briefs');
    const [laneEntries, briefEntries, nested] = await Promise.all([
      subdirectories.some((entry) => entry.name === 'lanes') ? list(lanes) : [],
      subdirectories.some((entry) => entry.name === 'briefs') ? list(briefs) : [],
      // Orchestrator sub-programs (o-store/lanes): one ENOENT-cheap read per direct subdirectory.
      Promise.all(subdirectories.filter((entry) => !['lanes', 'briefs'].includes(entry.name)).map(async (entry) => {
        const directory = path.join(plan, entry.name, 'lanes');
        return markdown(directory, await list(directory));
      })),
    ]);
    reports.push(...markdown(lanes, laneEntries), ...nested.flat());
    names.push(...briefEntries.filter((entry) => entry.isFile()).map((entry) => entry.name.replace(/\.[^.]+$/, '')));
  }));
  return { reports, names };
}

function laneReportVerdict(line) {
  return /^(DONE|PARKED|IMPLEMENTED_NOT_VERIFIED|BLOCKED|IN PROGRESS)\b/u
    .exec(line.replace(/^\uFEFF/u, '').replace(/^#+\s*/u, '').replace(/^status:?\s*/iu, ''))?.[1];
}

export async function liveBoardArchives(board, cutoff, { covered = false } = {}) {
  const directory = path.join(path.dirname(board), 'board-archive');
  const stem = path.basename(board, '.md');
  const prefix = `${stem}-before-`;
  let files;
  try { files = await fs.readdir(directory); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const cutoffDay = new Date(cutoff).toISOString().slice(0, 10);
  const archives = files.filter(file => !covered && file.startsWith(prefix) && file.endsWith('.md') && file.slice(prefix.length, prefix.length + 10) >= cutoffDay)
    .map(file => path.join(directory, file));
  // Recovery can fill a hole inside the live window. Only a recent reconstruction
  // can contain a recent post. The heading timestamp still decides liveness.
  // The unbounded verdict-key lookup needs only original rotation archives.
  if (cutoff > 0) {
    for (const file of files) {
      if (!file.startsWith(`${stem}-recovered-`) || !file.endsWith('.md')) continue;
      const archive = path.join(directory, file);
      if ((await fs.stat(archive)).mtimeMs >= cutoff) archives.push(archive);
    }
  }
  return archives;
}

/** Known names come from existing sources only: report and lane-folder names on the report
 * surfaces above, plan brief names, board senders (the board posted to and the archive), and
 * CHARTER leads. Action routing uses recent authorship or the active roster. */
async function inspectNames(board, headings, entries, actions, attributionLane) {
  const exactNames = new Set(entries.map(item => liveNameKey(actionAddressee(item) ? item.base : item.raw)));
  const actionNames = new Set(actions.map(item => liveNameKey(item.base)));
  const attributionKey = attributionLane && liveNameKey(attributionLane);
  if (attributionKey) actionNames.add(attributionKey);
  const known = new Set();
  const suggestions = new Set();
  const ended = new Map();
  const surfaces = await listReportSurfaces('.');
  for (const name of surfaces.names) known.add(nameKey(name));
  const readEndedReport = async (file, key, action) => {
    let handle;
    try {
      handle = await fs.open(file);
      for await (const line of handle.readLines()) {
        const verdict = laneReportVerdict(line);
        if (verdict && verdict !== 'IN PROGRESS' && (verdict !== 'PARKED' || action)) {
          ended.set(key, { file, line, verdict });
        }
        break;
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    } finally {
      await handle?.close();
    }
  };
  for (const file of surfaces.reports) {
    const lane = path.basename(file, '.md');
    known.add(nameKey(lane));
    suggestions.add(lane);
    const key = liveNameKey(lane);
    if (exactNames.has(key)) await readEndedReport(file, key, actionNames.has(key));
  }
  const read = async (file) => {
    try { return await fs.readFile(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
  };
  const tables = /^(?:\|\s*\*\*(.+?)\*\*\s*\|)/gmu;
  const charter = [...(await read(CHARTER_PATH)).matchAll(tables)].map(([, lead]) => lead);
  const roster = await read(ACTIVE_LEADS_PATH);
  const orchByLane = new Map();
  const orchestrators = new Set(charter.map(liveNameKey));
  const rosterNames = [];
  let orchestrator;
  for (const [, section, member] of roster.matchAll(/^##[ \t]+(.+?)\s*$|^[-*][ \t]+(.+?)\s*$/gmu)) {
    if (section) {
      orchestrator = section;
      orchestrators.add(liveNameKey(section));
    } else {
      const lane = member.replace(/^\*\*(.+)\*\*$/u, '$1');
      rosterNames.push(lane);
      if (orchestrator) orchByLane.set(liveNameKey(lane), orchestrator);
    }
  }
  const claims = [];
  const live = new Map();
  const now = Date.now();
  const cutoff = now - LIVE_LOOKBACK_MS;
  // Only unresolved names and ended-lane successor suggestions need older history.
  const missing = new Set(headings.map(({ sender }) => nameKey(sender)));
  for (const item of entries) {
    if (!isAllLeads(item)) for (const name of item.names) missing.add(nameKey(name));
  }
  for (const name of missing) if (known.has(name)) missing.delete(name);
  const missingLive = new Set(actionNames);
  const latest = new Map();
  const boardOwners = new Map();
  const recordBoardEnd = (key, parsed, file) => {
    const verdict = laneReportVerdict(parsed.kind) ?? laneReportVerdict(parsed.subject);
    if (verdict === 'DONE' || verdict === 'PARKED') ended.set(key, { file, line: verdict, verdict });
  };
  // Rotation moves only posts older than its cutoff, so once the live board holds a post from
  // before the lookback, every archive is older still: archives are read only when it does not.
  let covered = false;
  const files = async function* () {
    yield board;
    const recent = missingLive.size || ended.has(attributionKey)
      ? await liveBoardArchives(board, cutoff, { covered }) : [];
    yield* recent.sort().reverse();
    // An outdated roster entry can otherwise revive a lane after its final post rotates.
    const needsRosterStatus = () => [...actionNames].some(key =>
      orchByLane.has(key) && !ended.has(key) && !latest.has(key));
    if (needsRosterStatus()) {
      for (const archive of (await liveBoardArchives(board, 0)).sort().reverse()) {
        if (!recent.includes(archive)) yield archive;
        if (!needsRosterStatus()) break;
      }
    }
    if (ended.size || missing.size) yield ARCHIVED_BOARD_PATH;
  };
  history: for await (const file of files()) {
    // The main board precedes the rotation archive for successor suggestions.
    const handle = await fs.open(file, 'r').catch(error => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!handle) continue;
    try {
      for await (const parsed of readBoardHeadingChunks(handle.createReadStream({ autoClose: false }))) {
        const name = nameKey(parsed.sender);
        known.add(name);
        missing.delete(name);
        suggestions.add(parsed.sender);
        if (parsed.kind === 'CLAIM') claims.push(parsed.sender);
        const stamp = /^### (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC/u.exec(parsed.heading);
        const when = stamp ? Date.parse(`${stamp[1]}T${stamp[2]}:00Z`) : NaN;
        const key = liveNameKey(parsed.sender);
        if (file === board && when < cutoff) covered = true;
        // The writer prepends publications, including ones whose heading is backdated.
        if (file !== ARCHIVED_BOARD_PATH && when <= now
          && (actionNames.has(key) || (attributionLane && when >= cutoff))) {
          if (!latest.has(key)) {
            latest.set(key, { parsed, file });
            if (key === attributionKey) recordBoardEnd(key, parsed, file);
          }
          if (!boardOwners.has(key)) {
            const owner = parsed.entries.map(item => item.role ? item.base : item.raw)
              .find(name => orchestrators.has(liveNameKey(name)) || /\borch(?:estrator)?\b/iu.test(name));
            if (owner) boardOwners.set(key, owner);
          }
        }
        if (file !== ARCHIVED_BOARD_PATH && when >= cutoff && when <= now && !live.has(key)) {
          live.set(key, parsed.sender);
          missingLive.delete(key);
        }
        if (!ended.size && !missing.size && !missingLive.size) break history;
      }
    } finally {
      await handle.close();
    }
  }
  for (const [key, { parsed, file }] of latest) recordBoardEnd(key, parsed, file);
  const names = [...charter, ...[...roster.matchAll(tables)].map(([, lead]) => lead), ...rosterNames];
  for (const lead of names) {
    known.add(nameKey(lead));
    suggestions.add(lead);
    live.set(liveNameKey(lead), lead);
  }
  for (const key of ended.keys()) live.delete(key);
  const successor = (lane) => claims.find((sender) => sender.toLowerCase() === `${lane} (fresh)`.toLowerCase());
  // A lane that never named its orchestrator still reports in its program's folder. The lanes beside
  // it name one, on the roster or as the addressee of their own posts.
  const programOrchestrator = key => {
    const folders = new Set(surfaces.reports.filter(file => liveNameKey(path.basename(file, '.md')) === key).map(file => path.dirname(file)));
    const counts = new Map();
    for (const file of surfaces.reports) {
      if (!folders.has(path.dirname(file))) continue;
      const sibling = liveNameKey(path.basename(file, '.md'));
      const owner = orchByLane.get(sibling) ?? boardOwners.get(sibling);
      if (owner && liveNameKey(owner) !== liveNameKey(DEFAULT_ORCHESTRATOR)) counts.set(owner, (counts.get(owner) ?? 0) + 1);
    }
    return [...counts].sort(([, a], [, b]) => b - a)[0]?.[0];
  };
  const orchestratorFor = lane => {
    const key = liveNameKey(lane);
    return orchByLane.get(key) ?? boardOwners.get(key) ?? programOrchestrator(key);
  };
  const attributionRecipient = async lane => {
    for (const candidate of [successor(lane), orchestratorFor(lane), DEFAULT_ORCHESTRATOR]) {
      if (!candidate) continue;
      const key = liveNameKey(candidate);
      if (!live.has(key)) continue;
      for (const file of surfaces.reports) {
        if (liveNameKey(path.basename(file, '.md')) === key) await readEndedReport(file, key, true);
      }
      if (!ended.has(key)) return candidate;
    }
  };
  return { isKnown: (name) => known.has(nameKey(name)), suggestions, ended, successor, orchestratorFor, live, attributionRecipient };
}

const rollingVerdictKey = text => /^<!-- rolling-verdict:[a-f0-9]{64} -->\s*$/mu.exec(text)?.[0].trim();

function validateEntry(entry) {
  // OWNER-RULINGS: Usage economy and board conventions (2026-10-31).
  // History is deliberately not validated or rewritten.
  const headings = entry.toString('utf8').match(/^### [^\r\n]*/gm) ?? [];
  for (const heading of headings) {
    const match = /^### \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC — (.+?) → (.+?) — (CLAIM|ASK|URGENT|RULING|HOLD|LIFTED|INFO) — .+$/.exec(heading);
    if (!match) throw new Error('Use a board heading: ### YYYY-MM-DD HH:MM UTC — SENDER → ADDRESSEE — CLAIM|ASK|URGENT|RULING|HOLD|LIFTED — subject');
    const [, sender, addressees, type] = match;
    if (addressees.includes(';')) throw new Error('Separate board recipients with commas.');
    if (type === 'INFO' && (sender !== 'P03-COMMIT-CHECKS' || /\(act\)/iu.test(addressees))) {
      throw new Error('INFO is reserved for rolling check verdicts without action addressees.');
    }
    const entries = addresseeEntries(addressees);
    const broadcast = isBoardBroadcast({ entries, kind: type });
    // An informational copy on an ordinary lane post does not broadcast.
    if (!broadcast && entries.some(entry => isAllLeads(entry) && entry.role !== 'info')) {
      throw new Error('Address ALL leads only with RULING, URGENT or HOLD; name the intended lane for other posts.');
    }
    // P03 ruling 2026-11-20 09:30Z: watchers sleep through broadcasts about hosts and resources they do not use.
    const text = entry.toString('utf8');
    const leadingLines = text.slice(text.indexOf(heading) + heading.length).split(/\r?\n/, 4);
    if (broadcast && !readBoardAffects(leadingLines)?.trim()) {
      throw new Error('Under an ALL leads heading add the line "affects: <host|resource>[, ...]" (or "affects: all" when every lead must act).');
    }
  }
  if (headings.length === 0) throw new Error('Add a board heading with an allowed type: CLAIM, ASK, URGENT, RULING, HOLD or LIFTED.');
}

/** OWNER-RULINGS 2026-11-18 "Board hygiene" (2)-(3) and 2026-10-31 (13): refuse posts nobody
 * live must act on, drop ended names from mixed lists, and flag names that match no known lane.
 * Returns the entry to publish. */
async function screenEntry(board, entry) {
  let text = entry.toString('utf8');
  const headings = readBoardHeadings(text);
  const entriesToScreen = headings.flatMap(parsed => parsed.entries);
  const actions = entriesToScreen.filter(actionAddressee);
  const [notice] = headings;
  const [recipient] = entriesToScreen;
  const generatedRed = notice?.sender === 'P03-COMMIT-CHECKS' && notice.kind === 'URGENT'
    && /^Rolling generated outputs RED at [a-f0-9]{11}$/u.test(notice.subject);
  const attributionLane = headings.length === 1 && entriesToScreen.length === 1 && !recipient.role
    && rollingVerdictKey(text) && (
      generatedRed || (notice.sender === 'ROLLING-VERIFIER-1208' && notice.kind === 'ASK' && /^Please fix forward [a-f0-9]{11}$/u.test(notice.subject))
      || (notice.sender === 'P03-COMMIT-CHECKS' && notice.kind === 'URGENT' && /^(?:new type errors from [a-f0-9]{11}|\d+ new type error\(s\) at [a-f0-9]{11}|Your commit calls code that is not on v0\.3: .+)$/u.test(notice.subject))
      || (notice.sender === 'ROLLING-VERIFIER-1208' && notice.kind === 'CLAIM' && /^Rolling new diagnostics for \S+ at [a-f0-9]{11}$/u.test(notice.subject))
    ) ? recipient.raw : undefined;
  let names;
  try {
    names = await inspectNames(board, headings, entriesToScreen, actions, attributionLane);
  } catch (error) {
    if (actions.length) throw new Error(`Cannot verify (act) addressees against the board and active roster: ${error.message}`, { cause: error });
    if (attributionLane) throw error;
    console.error(`Warning: could not inspect lane names and reports (${error.code ?? error.name}); name and ended-lane checks skipped.`);
  }
  for (const parsed of headings) {
    const { heading, sender, kind, subject } = parsed;
    let { entries } = parsed;
    if (names) {
      const endedEntries = entries.filter(item => names.ended.has(liveNameKey(actionAddressee(item) ? item.base : item.raw)));
      const describe = item => {
        const name = actionAddressee(item) ? item.base : item.raw;
        const report = names.ended.get(liveNameKey(name));
        const successor = names.successor(name);
        return `${name} has ended (${report.file}: ${report.line})${successor ? `; its successor is ${successor}` : ''}`;
      };
      for (const item of entries.filter(actionAddressee)) {
        const key = liveNameKey(item.base);
        const status = names.ended.get(key)?.verdict;
        if (status === 'DONE' || status === 'PARKED') {
          const orchestrator = names.orchestratorFor(item.base);
          const redirect = orchestrator ? `${orchestrator} (act)` : `${DEFAULT_ORCHESTRATOR} (act) for orchestrator routing`;
          throw new Error(`Refusing (act) for ${item.base}: ${status}. Address ${redirect} instead.`);
        }
        if (!endedEntries.includes(item) && names.live.has(key)) continue;
        const live = [...names.live.values()];
        const closest = closestNames(item.base, live, false);
        const suggestions = closest.length ? ` Closest live names: ${closest.join(', ')}.` : '';
        if (endedEntries.includes(item)) throw new Error(`${describe(item)}.${suggestions}`);
        throw new Error(`Refusing (act) for ${item.base}: no board post in the last 24 hours and no active-leads roster entry.${suggestions}`);
      }
      if (attributionLane) {
        const live = names.live.get(liveNameKey(attributionLane));
        let owner = endedEntries.length || (generatedRed && !live)
          ? await names.attributionRecipient(attributionLane) : live;
        // This failure holds up everybody's generated files. The lane comes from a recent commit,
        // so a quiet board is no reason to drop the notice.
        if (generatedRed) owner ??= endedEntries.length ? DEFAULT_ORCHESTRATOR : attributionLane;
        if (owner) {
          text = text.replace(heading, () => heading.replace(` → ${parsed.to} — `, () => ` → ${owner} (act) — `));
          if (endedEntries.length) {
            text = text.replace(`\n- ${attributionLane}: fix forward`, () => `\n- ${owner}: route the fix forward from ${attributionLane}`);
          }
          continue;
        }
      }
      if (endedEntries.length && endedEntries.length === entries.length) {
        throw new Error(`Refusing a post whose addressees have all ended: ${endedEntries.map(describe).join('; ')}. Address the successor or route to a live owner.`);
      }
      if (endedEntries.length) {
        entries = entries.filter((item) => !endedEntries.includes(item));
        for (const item of endedEntries) console.error(`Warning: dropped ended addressee ${describe(item)}.`);
        const rewritten = heading.replace(` → ${parsed.to} — `, ` → ${entries.map((item) => item.raw).join(', ')} — `);
        text = text.replace(heading, () => rewritten);
      }
      const unknown = [[`sender`, sender], ...entries.filter((item) => !isAllLeads(item)).flatMap((item) => [
        ...(names.isKnown(item.raw) || names.isKnown(item.base) ? [] : [['addressee', item.raw === item.base || item.members.length ? item.base : item.raw]]),
        ...item.members.filter((member) => !names.isKnown(member)).map((member) => ['addressee', member]),
      ])].filter(([role, name]) => role !== 'sender' || !names.isKnown(name));
      for (const [role, name] of unknown) {
        const closest = closestNames(name, names.suggestions);
        console.error(`Warning: ${role} ${name} matches no known lane or orchestrator${closest.length ? `; did you mean ${closest.join(', ')}?` : ''} Use the exact board name (session titles start with it). Post will still land.`);
      }
    }
    // Shared-DB restarts (repo-dev, migrations) keep HOLD/LIFTED. A QA stack
    // reload prepares beside its incumbent, so its lanes need only the READY.
    if (kind === 'HOLD' && /\b(swap|LIFTED|reload)\b/i.test(subject) && !/repo-dev|shared[- ]DB|migration/i.test(subject)) {
      console.error('Warning: a stack reload that does not restart the shared DB posts only its final READY (or NOT_READY), addressed to that stack\'s lanes; keep HOLD/LIFTED for repo-dev and shared-DB restarts. Post will still land.');
    }
  }
  return Buffer.from(text, 'utf8');
}

function preserveHeadings(current, output) {
  const counts = new Map();
  const headings = (bytes) => bytes.toString('latin1').match(/^#{1,6} [^\r\n]*/gm) ?? [];
  for (const heading of headings(output)) counts.set(heading, (counts.get(heading) ?? 0) + 1);
  for (const heading of headings(current)) {
    const count = counts.get(heading) ?? 0;
    if (count === 0) throw new Error(`Refusing a board write that drops an existing heading: ${heading}`);
    counts.set(heading, count - 1);
  }
}

async function savePreviousBoard(board, current, mode, minimumLiveBytes) {
  const directory = path.join(path.dirname(board), '.board-backups', path.basename(board));
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const entries = await fs.readdir(directory);
  const versionName = /^\d{16}(?:-(\d+))?\.md$/u;
  const versions = entries.filter(name => versionName.test(name)).sort();
  const newest = versions.at(-1);
  const stamp = Math.max(Date.now(), Number(newest?.slice(0, 16) ?? 0) + 1);
  // Both sides of the final rename are valid, including an authorized rotation.
  // Legacy versions only have the pre-write bytes available for comparison.
  const recovery = 'before-shrink.md';
  let reserved = entries.includes(recovery);
  const expected = newest && (versionName.exec(newest)[1] ?? (await fs.stat(path.join(directory, newest))).size);
  if (Number(expected) > current.length) {
    await fs.rename(path.join(directory, newest), path.join(directory, recovery));
    versions.pop();
    reserved = true;
  }
  // Only this board's writer makes these drafts, under the same lock.
  const interrupted = entries.filter(name => name.endsWith('.draft') && versionName.test(name.slice(0, -6)));
  await Promise.all([...interrupted, ...versions.slice(0, Math.max(0, versions.length - PRE_REPLACE_VERSIONS + 1 + Number(reserved)))]
    .map(name => fs.rm(path.join(directory, name))));
  const version = path.join(directory, `${String(stamp).padStart(16, '0')}-${minimumLiveBytes}.md`);
  const temporary = `${version}.draft`;
  try {
    await fs.writeFile(temporary, current, { flag: 'wx', mode });
    if (!(await fs.readFile(temporary)).equals(current)) throw new Error('Board backup byte verification failed');
    await fs.rename(temporary, version);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

async function readBoardUnderLock(board) {
  const handle = await fs.open(board, 'r');
  try {
    const observed = await handle.stat({ bigint: true });
    const current = await handle.readFile();
    if (BigInt(current.length) !== observed.size) throw new Error('Board changed outside the lock; refusing a stale replacement');
    return { current, observed };
  } finally {
    await handle.close();
  }
}

async function replaceBoard(board, { current, observed }, candidate, mode, minimumBytes, prepended) {
  const { boardVersion, publishBoardPrepend, transientBoardPath } = await import('./boardPublication.mjs');
  const temporary = `${transientBoardPath(board)}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, candidate, { flag: 'wx', mode });
    const written = await fs.stat(temporary, { bigint: true });
    if (written.size < BigInt(minimumBytes) || written.size !== BigInt(candidate.length)) {
      throw new Error('Refusing a board write that would shrink or truncate its expected bytes');
    }
    const verified = await fs.readFile(temporary);
    if (!verified.equals(candidate)) throw new Error('Board byte verification failed; board was not replaced');
    await fs.chmod(temporary, mode);
    await savePreviousBoard(board, current, mode, Math.min(current.length, candidate.length));
    // Detect an outside writer without reading the board again under the lock.
    if (boardVersion(await fs.stat(board, { bigint: true })) !== boardVersion(observed)) {
      throw new Error('Board changed outside the lock; refusing a stale replacement');
    }
    await fs.rename(temporary, board);
    if (prepended) {
      // The rename changes ctime. Bind the hint to the committed file rather
      // than the draft, and keep the committed post if hint publication fails.
      try {
        const after = await fs.stat(board, { bigint: true });
        if (after.dev === written.dev && after.ino === written.ino
          && after.size === written.size && after.mtimeNs === written.mtimeNs) {
          await publishBoardPrepend(board, observed, after, prepended);
        }
      } catch (error) {
        console.error(`Board post published, but its prepend hint is unavailable: ${error.message}`);
      }
    }
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Daily rotation keeps every post since the start of the previous UTC day: at least the 24 hours
 * that live (act) routing reads (LIVE_LOOKBACK_MS) and today's posts for same-day deduplication,
 * at most 48 hours. The first post after a UTC day boundary archives older posts. */
const dailyRotationDay = now => new Date(Math.floor(now / DAY_MS) * DAY_MS - DAY_MS).toISOString().slice(0, 10);

function rotationArchive(board, rotateBefore) {
  return path.join(path.dirname(board), 'board-archive', `${path.basename(board, '.md')}-before-${rotateBefore.replaceAll(':', '-')}.md`);
}

async function exists(file) {
  try { await fs.stat(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function singleCommitLane(values) {
  if (values.length !== 1) return undefined;
  const lane = values[0].trim();
  return lane && !/[,→—\p{Cc}\p{Zl}\p{Zp}]/u.test(lane) ? lane : undefined;
}

export function commitMessageLane(git, message) {
  const values = [];
  for (const trailer of git(['interpret-trailers', '--parse'], { input: message }).split('\n')) {
    const match = /^Lane:(.*)$/iu.exec(trailer);
    if (match) values.push(match[1]);
  }
  return singleCommitLane(values);
}

const trailerFormat = key => `%(trailers:key=${key},valueonly,unfold,separator=%x00)`;
const laneFormat = trailerFormat('Lane');

export function commitLane(git, commit) {
  const values = git(['show', '-s', '--format=' + laneFormat, commit]);
  return singleCommitLane(values.split('\0'));
}

function commitTrailer(git, commit, key) {
  const values = git(['show', '-s', '--format=' + trailerFormat(key), commit]).split('\0');
  return values.length === 1 ? values[0].trim() || undefined : undefined;
}

export const commitSecurityReview = (git, commit) => commitTrailer(git, commit, 'Security-Review');
export const commitMigrationConsolidation = (git, commit) => commitTrailer(git, commit, 'Migration-Consolidation');

export function commitLanesSince(git, base, head, inputs = []) {
  const range = base ? [base + '..' + head] : ['-1', head];
  const rows = git(['--literal-pathspecs', 'log', '--first-parent', '--format=%H%x09' + laneFormat, ...range, '--', ...inputs]);
  return rows.trimEnd().split('\n').filter(Boolean).map(row => {
    const [commit, ...values] = row.split('\t');
    return { commit, lane: singleCommitLane(values.join('\t').split('\0')) };
  });
}

// Already-running report drainers spawn this writer for every publication.
function routeCommitReport(entry, repo) {
  const report = entry.toString('utf8');
  const heading = /^(### 20\d{2}-\d{2}-\d{2} \d{2}:\d{2} UTC — P03-COMMIT-CHECKS → )P03 ORCH( — URGENT — (?:Broad post-commit checks failed for|new type errors from) ([a-f0-9]{11})\r?\n)/u.exec(report);
  if (!heading) return entry;
  const action = /^- P03 ORCH: route to [^\r\n]+? for a fix forward(?=[.:])/u.exec(report.slice(heading[0].length));
  if (!action) return entry;
  const lane = commitLane(args => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }), heading[3]);
  if (!lane) return entry;
  const body = report.slice(heading[0].length + action[0].length);
  return Buffer.from(`${heading[1]}${lane}${heading[2]}- ${lane}: fix forward${body}`);
}

/** Post raw entry bytes; optional rotation archives older posts under the same lock. */
export async function postBoardEntry(board, entryFile, { rotateBefore, repo = repoRoot, env = process.env,
  oncePerUtcDay = false, slots = false, dailyRotation } = {}) {
  refuseArchivedBoard(board);
  const original = await fs.readFile(entryFile);
  validateEntry(original);
  const boardPath = await fs.realpath(board);
  refuseArchivedBoard(boardPath);
  // Compare real paths: a checkout reached through a symlink is still the canonical board.
  const canonicalBoard = path.resolve(repo, BOARD_PATH);
  const isCanonicalBoard = boardPath === await fs.realpath(canonicalBoard).catch(() => canonicalBoard);
  if (slots && path.basename(boardPath) !== 'SLOTS.md') throw new Error('--slots requires a SLOTS.md destination');
  const coordinationBoard = slots ? path.join(path.dirname(boardPath), 'BOARD.md') : board;
  const entry = await screenEntry(coordinationBoard, slots ? original : routeCommitReport(original, repo));
  let cutoff;
  if (rotateBefore !== undefined) {
    const normalized = /^\d{4}-\d{2}-\d{2}$/.test(rotateBefore)
      ? `${rotateBefore}T00:00:00.000Z`
      : rotateBefore.replace(/(T\d{2}:\d{2}:\d{2})Z$/, '$1.000Z');
    cutoff = Date.parse(normalized);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(normalized)
      || !Number.isFinite(cutoff) || new Date(cutoff).toISOString() !== normalized) {
      throw new Error('Rotation cutoff must be a valid YYYY-MM-DD date or UTC ISO timestamp');
    }
  }
  // Already-running compiler controllers ship only this module to read commit lanes.
  const { boardWriterLockPath } = await import('./boardPublication.mjs');
  const { acquireLock } = await import('./fileLock.mjs');
  const lockPath = boardWriterLockPath(boardPath);
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  const { release } = await acquireLock(lockPath);
  try {
    const read = await readBoardUnderLock(boardPath);
    const { current } = read;
    const text = entry.toString('utf8');
    const verdictKey = rollingVerdictKey(text);
    if (verdictKey && ['P03-COMMIT-CHECKS', 'ROLLING-VERIFIER-1208'].includes(parseBoardHeading(text.split('\n')[0])?.sender)) {
      if (current.includes(verdictKey)) return;
      for (const archive of await liveBoardArchives(boardPath, 0)) {
        if ((await fs.readFile(archive)).includes(verdictKey)) return;
      }
    }
    if (oncePerUtcDay) {
      const [post, ...others] = readBoardHeadings(entry.toString('utf8'));
      if (!post || others.length) throw new Error('A daily board post must have exactly one heading');
      const day = post.heading.slice(4, 14);
      if (readBoardHeadings(current.toString('utf8')).some(previous =>
        previous.heading.startsWith(`### ${day} `) && previous.sender === post.sender
        && previous.kind === post.kind && previous.subject === post.subject)) return;
    }
    const mode = Number(read.observed.mode & 0o777n);
    if (rotateBefore === undefined && (dailyRotation ?? isCanonicalBoard)) {
      const day = dailyRotationDay(Date.now());
      if (!await exists(rotationArchive(boardPath, day))) {
        rotateBefore = day;
        cutoff = Date.parse(`${day}T00:00:00.000Z`);
      }
    }
    let retainedBoard = current;
    let minimumBytes = current.length + entry.length;
    // Rotation selects existing posts only: the entry being published always lands on the board,
    // whatever its timestamp, so watchers of the live board still deliver it.
    if (rotateBefore !== undefined) {
      const headings = [...current.toString('latin1').matchAll(/^### 20[^\n]*/gm)];
      const retained = [current.subarray(0, headings[0]?.index ?? current.length)];
      const archived = [];
      for (const [index, heading] of headings.entries()) {
        const timestamp = /^### (20\d{2}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC\b/.exec(heading[0]);
        const post = current.subarray(heading.index, headings[index + 1]?.index ?? current.length);
        // Unrecognized headings stay visible for manual reconciliation.
        const isOld = timestamp && Date.parse(`${timestamp[1]}T${timestamp[2]}:00Z`) < cutoff;
        (isOld ? archived : retained).push(post);
      }
      if (archived.length) {
        const tail = Buffer.concat(archived);
        const archive = rotationArchive(boardPath, rotateBefore);
        await fs.mkdir(path.dirname(archive), { recursive: true });
        // Exclusive creation preserves an earlier archive, including one left by an interrupted rotation.
        await fs.writeFile(archive, tail, { flag: 'wx', mode });
        const verified = await fs.readFile(archive);
        if (verified.length !== tail.length) {
          throw new Error('Archive size verification failed; board was not trimmed');
        }
        if ([...verified.toString('latin1').matchAll(/^### 20/gm)].length !== archived.length) {
          throw new Error('Archive heading count verification failed; board was not trimmed');
        }
        if (!verified.equals(tail)) {
          throw new Error('Archive byte verification failed; board was not trimmed');
        }
        retainedBoard = Buffer.concat(retained);
        // Rotation regroups posts: the retained board and the archive together keep every heading.
        preserveHeadings(current, Buffer.concat([retainedBoard, verified]));
        minimumBytes = retainedBoard.length + entry.length;
      }
    }
    // An ordinary post keeps every existing heading by construction: the board read under the lock
    // is concatenated around the entry, the temp read-back must equal that candidate, and an
    // unchanged board version proves nothing landed outside the lock in between.
    // latin1 keeps regexp offsets equal to byte offsets, even for non-ASCII history.
    const offset = /^### 20/m.exec(retainedBoard.toString('latin1'))?.index ?? retainedBoard.length;
    const separator = entry.length > 0 && entry.at(-1) !== 10 ? Buffer.from('\n') : Buffer.alloc(0);
    const candidate = Buffer.concat([retainedBoard.subarray(0, offset), entry, separator, retainedBoard.subarray(offset)]);
    let prepended;
    if (offset === 0 && retainedBoard === current && current.subarray(0, 4).equals(Buffer.from('### '))) {
      const state = {};
      readBoardHeadings(text, state);
      // A prefix that opens a fence or comment can change the interpretation
      // of the old Markdown. Recover through the same full reader in that case.
      if (!state.fence && !state.comment) prepended = entry.length + separator.length;
    }
    await replaceBoard(boardPath, read, candidate, mode, minimumBytes, prepended);
  } finally {
    await release();
  }

  const proof = isCanonicalBoard && readBoardGreenPointer(entry.toString('utf8'));
  if (proof) {
    try {
      const { kickQaGreenCheck } = await import('../../apps/stack/scripts/stack/qa_green.mjs');
      await kickQaGreenCheck({ repoDir: repo, env });
    } catch (error) {
      console.error(`Board entry published, but the QA green check could not be kicked: ${error.message}`);
      const scratch = await fs.mkdtemp(path.join(tmpdir(), 'qa-cut-wake-'));
      try {
        const failure = path.join(scratch, 'entry.md');
        const at = new Date().toISOString().slice(0, 16).replace('T', ' ');
        await fs.writeFile(failure, `### ${at} UTC — P03-COMMIT-CHECKS → Systemic, P03 ORCH — URGENT — QA cut ${proof.revision} qa_cut_wake_failed\n\naffects: qa-green\n\nThe Board ruling was published but pointer reconciliation could not start.\n`);
        await postBoardEntry(boardPath, failure, { repo, env });
      } finally { await fs.rm(scratch, { recursive: true, force: true }); }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const positional = process.argv.slice(2);
  const slots = positional[0] === '--slots';
  if (slots) positional.shift();
  // With only an entry file, use the canonical destination.
  if (positional.length === 1 || (positional.length === 2 && positional[1].startsWith('--'))) {
    positional.unshift(slots ? defaultSlots : defaultBoard);
  }
  const [board, entryFile, option, ...extra] = positional;
  const rotateBefore = option?.startsWith('--rotate-before=') ? option.slice('--rotate-before='.length) : undefined;
  const operation = board && entryFile && !extra.length && (!option || rotateBefore !== undefined)
    ? postBoardEntry(board, entryFile, { rotateBefore, slots })
    : Promise.reject(new Error('Usage: node scripts/board/postBoardEntry.mjs [--slots] [<destination>] <entry-file> [--rotate-before=YYYY-MM-DDTHH:mm:ssZ] (YYYY-MM-DD also accepted)'));
  operation.catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
