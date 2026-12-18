import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { on } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultBoard } from './postBoardEntry.mjs';
import { watchBoard } from './watchBoard.mjs';

async function invoke(cli, args, kind, signal) {
  const child = spawn(cli, [...args, '--json'], { stdio: ['ignore', 'pipe', 'ignore'], signal });
  let text = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { text += chunk; });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  let response;
  try { response = JSON.parse(text); } catch { /* Never log run contents. */ }
  if (code !== 0 || !response?.ok || response.kind !== kind) {
    const errorCode = /^[a-z0-9_]+$/.test(response?.error?.code) ? response.error.code : 'unknown';
    throw Object.assign(new Error(`Happier ${kind} failed (${errorCode}, exit ${code})`), { code: errorCode });
  }
  return response.data;
}

export function happierRun(cli, host, signal) {
  return async (op, id, ...args) => {
    const data = await invoke(cli, ['session', 'run', op, host, id, ...args], 'session_run_' + op, signal);
    if (data?.sessionId !== host || (data.runId ?? data.run?.runId) !== id) {
      throw new Error(`Unexpected Happier ${op} destination for ${id}`);
    }
    return data;
  };
}

async function listRunning(cli, host, signal) {
  const data = await invoke(cli, ['session', 'run', 'list', host, '--status', 'running', '--limit', '200'],
    'session_run_list', signal);
  if (data?.sessionId !== host || !Array.isArray(data.runs)) throw new Error('Invalid running Run inventory');
  return data.runs.filter(run => run.status === 'running').map(run => run.runId);
}

async function deliverSessionWake({ cli, sessionId, pending, liveness, signal }) {
  if (!pending.size && !liveness) return 'quiet';
  const { session } = await invoke(cli, ['session', 'status', sessionId, '--live'], 'session_status', signal);
  if (session?.id !== sessionId || !session.active || session.archivedAt) return 'unavailable';
  try {
    const idle = await invoke(cli, ['session', 'wait', sessionId, '--timeout', '1'], 'session_wait', signal);
    if (idle?.sessionId !== sessionId || idle.idle !== true) return 'unavailable';
  } catch (error) {
    if (error.code === 'timeout') return 'busy';
    throw error;
  }
  const sent = await invoke(cli, ['session', 'send', sessionId, wakeMessage(pending)],
    'session_send', signal);
  if (sent?.sessionId !== sessionId) throw new Error('Unexpected Happier Session send destination');
  return 'sent';
}

function wakeMessage(pending) {
  return pending.size ? [...pending].join('\n') : 'Liveness check. Verify handles, post status and end your turn.';
}

export async function deliverWake({ run, runId, pending, liveness = false }) {
  if (!pending.size && !liveness) return 'quiet';
  const activity = async () => {
    const { run: state } = await run('get', runId);
    if (state?.runId !== runId || state.status !== 'running'
        || state.ioMode !== 'request_response' || state.runClass !== 'long_lived'
        || state.permissionMode !== 'yolo') return undefined;
    return state.turnInFlight;
  };
  const busy = await activity();
  if (busy === true) return 'busy';
  if (busy !== false) return 'unavailable';
  await run('send', runId, wakeMessage(pending));
  // The acknowledgment settles delivery. A later observation can only confirm activity.
  try {
    return await activity() === true ? 'sent' : 'unconfirmed';
  } catch {
    return 'unconfirmed';
  }
}

const fullId = /^run_[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const shortId = /^run_[\da-f]{8}$/i;
const sessionRow = /^- (.+?) — (?:existing )?Happier session `?(c[a-z0-9]{24})\b/i;
const rosterHeading = /^## (Live lanes|Active lanes|[\w-]+-hosted runs)(?: \(.*\))?\s*$/i;

function readRosterRows(text) {
  let section;
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^#{1,2} /.test(line)) {
      section = rosterHeading.exec(line)?.[1].toLowerCase();
      continue;
    }
    if (!section || !/^\s*(?:-|\|)\s*/.test(line)) continue;
    const session = section === 'live lanes' && sessionRow.exec(line);
    if (session) {
      rows.push({ lane: session[1], sessionId: session[2], wip: false, children: [], reports: '' });
      continue;
    }
    const [lane, handle, state, details = '', reports = ''] = line.trim()
      .replace(/^(?:-\s+|\|)/, '').split('|').map(cell => cell.trim().replaceAll('`', ''));
    const status = /^(wip|idle)(?=$|[, ])/i.exec(state)?.[1].toLowerCase();
    if (!handle || !lane) continue;
    const runId = handle.replace(/\s+\([^)]*\)$/, '');
    if (!fullId.test(runId) && !shortId.test(runId)) continue;
    if (section !== 'live lanes') {
      if (line.trimStart().startsWith('|')) {
        rows.push({ lane, runId, requireRunning: true, wip: false, children: [], reports: '' });
      }
      continue;
    }
    if (!status) continue;
    // Prose scope is descriptive. Only a field made up of full handles subscribes to child Runs.
    const handles = details.split(/[\s,]+/).filter(Boolean);
    const children = handles.every(child => fullId.test(child)) ? [...new Set(handles)] : [];
    rows.push({ lane, runId, requireRunning: shortId.test(runId), wip: status === 'wip', children,
      reports: reports === '-' ? '' : reports });
  }
  return rows;
}

function bindRosterRows(candidates, runningIds) {
  const rows = [];
  for (const { requireRunning, ...row } of candidates) {
    if (requireRunning) {
      const { runId } = row;
      const matches = runningIds.filter(candidate => candidate === runId
        || (shortId.test(runId) && fullId.test(candidate) && candidate.startsWith(runId + '-')));
      if (matches.length !== 1) continue;
      [row.runId] = matches;
    }
    if (row.children.includes(row.runId)) throw new Error('Invalid wake row for ' + row.lane);
    rows.push(row);
  }
  const names = new Set();
  const recipients = new Set();
  for (const row of rows) {
    const key = row.runId ?? row.sessionId;
    if (names.has(row.lane) || recipients.has(key)) throw new Error('Duplicate wake row for ' + row.lane);
    names.add(row.lane);
    recipients.add(key);
  }
  return rows;
}

export function parseRoster(text, runningIds = []) {
  return bindRosterRows(readRosterRows(text), runningIds);
}

// Each wake changes one lane's deadline. A fixed interval could leave a lane
// that joined just after a tick idle for almost two intervals.
export function scheduleHeartbeat(lanes) {
  let timer;
  function arm() {
    clearTimeout(timer);
    let next = Infinity;
    for (const lane of lanes.values()) next = Math.min(next, lane.due());
    if (Number.isFinite(next)) timer = setTimeout(tick, Math.max(0, next - Date.now()));
  }
  function tick() {
    const now = Date.now();
    for (const lane of lanes.values()) if (lane.due() <= now) void lane.flush();
    arm();
  }
  return arm;
}

export async function serve({ roster, stateDir, orchestrator, heartbeat, host, cli, board, signal }) {
  await fs.mkdir(stateDir, { recursive: true });
  const lanes = new Map();
  const arm = scheduleHeartbeat(lanes);
  function start(row) {
    const recipient = row.runId ?? row.sessionId;
    const controller = new AbortController();
    const { signal } = controller;
    const run = happierRun(cli, host, signal);
    const pending = new Set();
    const waits = new Map();
    let lastActivity = Date.now();
    let sending = false;
    let dirty = false;
    let wip = row.wip;
    let stalled = false;

    async function flush() {
      if (sending || signal.aborted || stalled) return;
      sending = true;
      try {
        do {
          dirty = false;
          const batch = new Set(pending);
          const liveness = wip && Date.now() - lastActivity >= heartbeat;
          const outcome = row.runId
            ? await deliverWake({ run, runId: row.runId, pending: batch, liveness })
            : await deliverSessionWake({ cli, sessionId: row.sessionId, pending: batch, liveness, signal });
          if (signal.aborted || outcome === 'quiet') return;
          lastActivity = Date.now();
          if (outcome === 'busy') return;
          if (outcome === 'unavailable') {
            stalled = true;
            console.error('Wake target unavailable', row.lane, recipient);
            return;
          }
          for (const item of batch) pending.delete(item);
          if (outcome === 'unconfirmed') console.error('Wake accepted, activity unconfirmed', row.lane, recipient);
          else console.log('Woke', row.lane, batch.size || 'liveness');
        } while (dirty);
      } catch (error) {
        if (!signal.aborted) {
          lastActivity = Date.now();
          console.error(row.lane, error.message);
        }
      } finally {
        sending = false;
        if (!signal.aborted) arm();
      }
    }
    function enqueue(lines) {
      for (const line of lines) pending.add(line);
      dirty = true;
      void flush();
    }
    function update(next) {
      wip = next.wip;
      for (const [id, waiter] of waits) {
        if (!next.children.includes(id)) {
          waiter.abort();
          waits.delete(id);
        }
      }
      for (const id of next.children) {
        if (waits.has(id)) continue;
        const waiter = new AbortController();
        waits.set(id, waiter);
        const wait = happierRun(cli, host, waiter.signal);
        async function observe() {
          while (!waiter.signal.aborted) {
            const { status, disposition } = await wait('wait', id, '--timeout', '3600');
            if (waiter.signal.aborted) return;
            if (status === 'running' || disposition === 'observation_timeout') continue;
            if (!['succeeded', 'failed', 'cancelled', 'timeout'].includes(status)) {
              throw new Error('Unknown run wait response for ' + id);
            }
            enqueue([`Run ${id} finished with ${status}`]);
            return;
          }
        }
        observe().catch(error => {
          if (!waiter.signal.aborted) {
            waits.delete(id);
            console.error(row.lane, error.message);
          }
        });
      }
    }
    const args = ['--board', board, '--name', row.lane, '--action-only', '--seen',
      path.join(stateDir, recipient + '.seen.jsonl')];
    if (row.reports) args.push('--reports', row.reports);
    watchBoard(args, { signal, onActions: enqueue }).catch(error => {
      if (!signal.aborted) console.error(row.lane, 'watch failed', error.message);
    });
    update(row);
    const due = () => !stalled && !sending && (wip || pending.size) ? lastActivity + heartbeat : Infinity;
    return { row, update, flush, due, stop() {
      controller.abort();
      for (const waiter of waits.values()) waiter.abort();
    } };
  }
  async function reload() {
    const contents = await fs.readFile(roster, 'utf8');
    const candidates = readRosterRows(contents);
    const runningIds = candidates.some(row => row.requireRunning) ? await listRunning(cli, host, signal) : [];
    const rows = bindRosterRows(candidates, runningIds);
    const recipients = new Map(rows.map(row => [row.runId ?? row.sessionId, row]));
    for (const [id, lane] of lanes) {
      const row = recipients.get(id);
      if (!row || row.lane !== lane.row.lane || row.reports !== lane.row.reports) {
        lane.stop();
        lanes.delete(id);
      }
    }
    for (const [id, row] of recipients) {
      const current = lanes.get(id);
      if (current) current.update(row);
      else {
        console.log('Enrolled', orchestrator, row.lane, id, row.wip ? 'with liveness' : 'for events');
        lanes.set(id, start(row));
      }
    }
    arm();
  }
  try {
    const watcher = watch(path.dirname(roster));
    try {
      const events = on(watcher, 'change', { signal });
      await reload();
      if (!lanes.size) console.error('No enabled wake rows in the live lanes sections.');
      for await (const [, file] of events) {
        if (!file || file === path.basename(roster)) await reload();
      }
    } finally {
      watcher.close();
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    for (const lane of lanes.values()) lane.stop();
    lanes.clear();
    arm();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: Object.fromEntries(
    ['orchestrator', 'host-session', 'roster', 'state-dir', 'liveness-min', 'cli', 'board']
      .map(key => [key, { type: 'string' }])) });
  const minutes = Number(values['liveness-min'] ?? 35);
  if (!values.orchestrator || !values['host-session'] || !values.roster || !values['state-dir']
      || !Number.isInteger(minutes) || minutes < 30 || minutes > 40) {
    throw new Error('Expected --orchestrator NAME --host-session ID --roster ledger.md --state-dir DIR [--liveness-min 30..40] [--cli PATH]');
  }
  const controller = new AbortController();
  for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => controller.abort());
  await serve({ roster: path.resolve(values.roster), stateDir: path.resolve(values['state-dir']),
    orchestrator: values.orchestrator, host: values['host-session'], cli: values.cli ?? 'happier',
    board: values.board ?? defaultBoard, heartbeat: minutes * 60_000, signal: controller.signal });
}
