import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { on } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultBoard, postBoardEntry } from './postBoardEntry.mjs';
import { watchBoard } from './watchBoard.mjs';

export function happierRun(cli, host, signal) {
  return async (op, id, ...args) => {
    const child = spawn(cli, ['session', 'run', op, host, id, ...args, '--json'],
      { stdio: ['ignore', 'pipe', 'ignore'], signal });
    let text = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { text += chunk; });
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    let response;
    try { response = JSON.parse(text); } catch { /* Never log run contents. */ }
    if (code !== 0 || !response?.ok || response.kind !== 'session_run_' + op
        || response.data?.sessionId !== host || (response.data.runId ?? response.data.run?.runId) !== id) {
      throw new Error(`Happier ${op} failed for ${id} (exit ${code})`);
    }
    return response.data;
  };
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
  const message = pending.size ? [...pending].join('\n') : 'Liveness check. Verify handles, post status and end your turn.';
  for (let attempt = 0; attempt < 2; attempt++) {
    await run('send', runId, message, '--resume');
    const active = await activity();
    if (active === true) return 'sent';
    if (active !== false) return 'unavailable';
  }
  return 'stalled';
}

const fullId = /^run_[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function parseRoster(text) {
  // Free-form notes, historical entries and abbreviated IDs are never delivery targets.
  let live = false;
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^#{1,2} /.test(line)) {
      live = /^## Live lanes\b/i.test(line);
      continue;
    }
    if (!live) continue;
    const [lane, runId, status, handles = '', reports = ''] = line.trim()
      .replace(/^(?:-\s+|\|)/, '').split('|').map(cell => cell.trim().replaceAll('`', ''));
    if (!['wip', 'idle'].includes(status)) continue;
    if (!fullId.test(runId)) {
      if (runId?.startsWith('run_')) console.error('Skipping abbreviated run ID for', lane);
      continue;
    }
    const children = [...new Set((handles === '-' ? '' : handles).split(/[\s,]+/).filter(Boolean))];
    if (!lane || children.some(id => !fullId.test(id) || id === runId)
        || rows.some(row => row.lane === lane || row.runId === runId)) {
      throw new Error('Invalid or duplicate wake row for ' + lane);
    }
    rows.push({ lane, runId, wip: status === 'wip', children, reports: reports === '-' ? '' : reports });
  }
  return rows;
}

async function stall(orchestrator, row, stateDir, reason) {
  const title = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const file = path.join(stateDir, row.runId + '.stall.md');
  await fs.writeFile(file, `### ${title} UTC — WAKE SERVICE → ${orchestrator} (act) — URGENT — Wake stalled for ${row.lane}\n\n${reason} for ${row.runId}. Check the existing run before resuming.\n\nLane: WAKE SERVICE\n`);
  await postBoardEntry(defaultBoard, file);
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
          const outcome = await deliverWake({ run, runId: row.runId, pending: batch,
            liveness: wip && Date.now() - lastActivity >= heartbeat });
          if (signal.aborted || outcome === 'quiet') return;
          lastActivity = Date.now();
          if (outcome === 'busy') return;
          if (outcome !== 'sent') {
            stalled = true;
            await stall(orchestrator, row, stateDir, outcome);
            return;
          }
          for (const item of batch) pending.delete(item);
          console.log('Woke', row.lane, batch.size || 'liveness');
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
            const { status } = await wait('wait', id, '--timeout', '3600');
            if (waiter.signal.aborted) return;
            if (status === 'running') continue;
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
      path.join(stateDir, row.runId + '.seen.jsonl')];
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
    const rows = parseRoster(await fs.readFile(roster, 'utf8'));
    for (const [id, lane] of lanes) {
      if (!rows.some(row => row.runId === id && row.lane === lane.row.lane && row.reports === lane.row.reports)) {
        lane.stop();
        lanes.delete(id);
      }
    }
    for (const row of rows) {
      const current = lanes.get(row.runId);
      if (current) current.update(row);
      else lanes.set(row.runId, start(row));
    }
    arm();
  }
  try {
    const watcher = watch(path.dirname(roster));
    try {
      const events = on(watcher, 'change', { signal });
      await reload();
      if (!lanes.size) console.error('No enabled wake rows. Expected full run IDs under ## Live lanes.');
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
