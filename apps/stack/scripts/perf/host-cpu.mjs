import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';

let linuxClockTicks;
function clockTicksPerSecond() {
  if (linuxClockTicks) return linuxClockTicks;
  const frequency = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }));
  if (!(frequency > 0)) throw new Error('Linux CPU clock tick frequency is unavailable');
  linuxClockTicks = frequency;
  return frequency;
}

function readProcessCpu(pid, includeWaitedChildren) {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  // comm (field 2) can contain spaces and closing parentheses.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/);
  const ticks = Number(fields[11]) + Number(fields[12])
    + (includeWaitedChildren ? Number(fields[13]) + Number(fields[14]) : 0);
  return { ticks, started: fields[19] };
}

export function readLinuxProcessCpuUsec(pid) {
  if (process.platform !== 'linux') return null;
  try {
    const { ticks } = readProcessCpu(pid, false);
    return Number.isSafeInteger(ticks) ? Math.round(ticks * 1_000_000 / clockTicksPerSecond()) : null;
  } catch {
    // A sampled process may already be gone or its stat file inaccessible.
    return null;
  }
}

export function competingCpuCores(before, after, ticksPerSecond) {
  if (!before || !after || before.workload.some((row, index) => row.started !== after.workload[index]?.started)) return null;
  const elapsedMs = after.atMs - before.atMs;
  const busyMs = after.busyMs - before.busyMs;
  const workloadTicks = after.workload.reduce((sum, row, index) => sum + row.ticks - before.workload[index].ticks, 0);
  if (!(elapsedMs > 0) || !(busyMs >= 0) || !(workloadTicks >= 0)) return null;
  return Math.max(0, busyMs - workloadTicks * 1000 / ticksPerSecond) / elapsedMs;
}

export function createHostCpuSampler(workloadPids = []) {
  if (process.platform !== 'linux') return { snapshot: () => null, measure: () => null };
  const ticksPerSecond = clockTicksPerSecond();
  const pids = [...new Set(workloadPids)];
  if (pids.some(pid => !Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid)) {
    throw new Error('Workload PIDs must identify dedicated processes outside the runner');
  }
  return {
    snapshot() {
      try {
        const busyMs = cpus().reduce((sum, { times }) => sum + times.user + times.nice + times.sys + times.irq, 0);
        const workload = [readProcessCpu(process.pid, true), ...pids.map(pid => readProcessCpu(pid, false))];
        return { atMs: performance.now(), busyMs, workload };
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'EACCES' || error.code === 'EPERM') return null;
        throw error;
      }
    },
    measure: (before, after) => competingCpuCores(before, after, ticksPerSecond),
  };
}
