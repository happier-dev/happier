import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readLinuxProcessCpuUsec } from '../../apps/stack/scripts/perf/host-cpu.mjs';
import { LONG_LIVED_SSH_SERVER_ALIVE } from '../../apps/stack/scripts/utils/dev_targets/ssh_liveness.mjs';
import { STALL_CPU_SAMPLE_MS, STALL_CPU_USEC_PER_MS, STALL_CPU_WINDOW_MS } from '../../apps/stack/scripts/utils/proc/admission_stall_policy.mjs';

const PROGRESS = 'HAPPIER_WORKER_ROWS_PROGRESS\t';
export const WORKER_ROWS_STALLED = 'worker-progress-stalled';
export function reportWorkerRowsProgress(detail) {
  process.stderr.write(`${PROGRESS}${detail}\n`);
}

/** Read accumulated CPU for the turn's own descendants, including on macOS. */
export function workerRowsCpuTimes(processTable, rootPid) {
  const children = new Map();
  for (const row of processTable.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(?:(\d+)-)?(\d+(?::\d+)*:\d+(?:\.\d+)?)\s*$/u.exec(row);
    if (!match) continue;
    const [, pid, parent, days, time] = match;
    const seconds = Number(days ?? 0) * 86400 + time.split(':').reduce((total, part) => total * 60 + Number(part), 0);
    const siblings = children.get(Number(parent)) ?? [];
    siblings.push([Number(pid), Math.round(seconds * 1_000_000)]);
    children.set(Number(parent), siblings);
  }
  const owned = new Map();
  const pending = [rootPid];
  while (pending.length) {
    for (const [pid, time] of children.get(pending.pop()) ?? []) {
      if (pid === rootPid || owned.has(pid)) continue;
      owned.set(pid, time);
      pending.push(pid);
    }
  }
  return owned;
}

function sampleDescendants(rootPid, observe) {
  let previous = new Map();
  let sampledAt = performance.now();
  const sample = () => {
    const now = performance.now();
    let advanced = 0;
    try {
      const current = workerRowsCpuTimes(execFileSync('ps', ['-A', '-o', 'pid=,ppid=,time='], { encoding: 'utf8' }), rootPid);
      for (const [pid, psTime] of current) {
        // Linux ps rounds down to seconds. A single rollover from idle
        // service pings exceeds the CPU threshold for a one-minute sample.
        const time = readLinuxProcessCpuUsec(pid) ?? psTime;
        current.set(pid, time);
        advanced += Math.max(0, time - (previous.get(pid) ?? 0));
      }
      previous = current;
    } catch {
      // Only observations advance the deadline. The launcher's idle signal
      // also covers a worker unable to deliver process samples.
      previous.clear();
    }
    observe(now, previous.size ? advanced : null, now - sampledAt);
    sampledAt = now;
  };
  const timer = setInterval(sample, STALL_CPU_SAMPLE_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/** Transfers CPU progress across SSH even while one compiler has no output. */
export function startWorkerRowsCpuProgress() {
  return sampleDescendants(process.pid, (_, advanced, elapsed) => {
    if (advanced !== null && advanced >= elapsed * STALL_CPU_USEC_PER_MS) {
      reportWorkerRowsProgress(`worker CPU +${(advanced / 1_000_000).toFixed(2)}s`);
    }
  });
}

export const COMMIT_RENDERER_STALLED = 'commit_renderer_stalled';

/** The custody leader owns the generator, its inspection workers and esbuild. */
export function watchBundledRenderer(child) {
  if (process.platform === 'win32') return;
  let lastProgress = performance.now();
  let failure;
  const progress = () => { lastProgress = performance.now(); };
  child.stderr.on('data', progress);
  const stop = sampleDescendants(child.pid, (now, advanced, elapsed) => {
    // Missing process data cannot prove a stall. A quiet CPU-bound render
    // can take as long as it needs without extending the publication queue.
    if (advanced === null || advanced >= elapsed * STALL_CPU_USEC_PER_MS) lastProgress = now;
    if (failure || now - lastProgress < STALL_CPU_WINDOW_MS) return;
    failure = Object.assign(new Error(`Bundled plugin renderer stalled for ${STALL_CPU_WINDOW_MS} ms without output or CPU progress. Retry publication.`),
      { code: COMMIT_RENDERER_STALLED });
    child.kill('SIGKILL');
  });
  return () => {
    stop();
    child.stderr.off('data', progress);
    return failure;
  };
}

/** Observe only this SSH child and close its existing custody lifeline on idle. */
export function watchGitWorkerTransport(child, { label, log, onDiagnostic }) {
  const { intervalSeconds, countMax } = LONG_LIVED_SSH_SERVER_ALIVE;
  const idleMs = STALL_CPU_WINDOW_MS;
  const code = WORKER_ROWS_STALLED;
  const source = '[rolling-head-typecheck]';
  let deadline, disconnect, failure;
  let lastProgress = 'SSH dispatch';
  let compiling = false;
  const arm = () => {
    clearTimeout(deadline);
    deadline = setTimeout(() => {
      failure = Object.assign(new Error(`${label}: no worker progress for ${idleMs} ms. Last progress: ${lastProgress}`), { code });
      log(`${source} ${code}: ${failure.message}. Closing SSH custody lifeline.`);
      child.stdin.end();
      // A stalled bootstrap may never consume EOF. Give custody the existing
      // SSH liveness window to clean up before ending this transport.
      disconnect = setTimeout(() => {
        log(`${source} ${label}: SSH did not settle after lifeline close. Ending the recorded transport.`);
        child.kill();
      }, intervalSeconds * countMax * 1000);
    }, idleMs);
  };
  const lines = createInterface({ input: child.stderr, crlfDelay: Infinity });
  lines.on('line', line => {
    if (!line.startsWith(PROGRESS)) {
      log(line);
      onDiagnostic?.(line);
      return;
    }
    if (failure) return;
    lastProgress = line.slice(PROGRESS.length);
    log(`${source} ${label}: ${lastProgress}`);
    if (/^(?:waiting for the .* worktree|preparing dependencies for |requesting .* admission)/u.test(lastProgress)) {
      compiling = false;
      clearTimeout(deadline);
    } else if (lastProgress.startsWith('compiling ')) {
      compiling = true;
    }
    if (compiling) arm();
  });
  return () => {
    clearTimeout(deadline);
    clearTimeout(disconnect);
    lines.close();
    return failure;
  };
}
