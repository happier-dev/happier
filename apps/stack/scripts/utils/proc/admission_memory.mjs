import { readFileSync, statfsSync } from 'node:fs';
import { basename } from 'node:path';

/** Match native_process_priority.sh's user-systemd payload placement, even
 * when the broker itself runs outside the jobs slice. */
const jobsSlice = uid => `/user.slice/user-${uid}.slice/user@${uid}.service/happier.slice/happier-jobs.slice`;
const jobsSliceDirectory = () => `/sys/fs/cgroup${jobsSlice(process.getuid())}`;

/** Remote dispatch wrappers place queued admission clients inside the jobs
 * slice (nl1 2026-11-14: 103 clients, 8,066 MiB PSS), so their own pages are
 * charged to the headroom they wait for. Clients elsewhere are not. */
export function isInAdmissionJobsSlice(pid) {
  try {
    const path = readFileSync(`/proc/${pid}/cgroup`, 'utf8').match(/^0::(.*)$/m)?.[1] ?? '';
    return path.startsWith(`${jobsSlice(process.getuid())}/`);
  } catch { return false; }
}

// Clients loaded before the 2026-11-19 16:02Z working-set cutover still import
// this name while settling their payload. Skip their obsolete lifetime sample.
// Remove after the pre-cutover client cohort has drained.
export function readJobScopePeakKiB() {
  return null;
}

const readProcessCgroup = (pid, read) => read(`/proc/${pid ?? 'self'}/cgroup`, 'utf8').match(/^0::(.*)$/m)?.[1] ?? '';

function readJobScopePath(pid, read) {
  const path = readProcessCgroup(pid, read);
  return path.startsWith(`${jobsSlice(process.getuid())}/`)
    && /\/happier-jobs-\d+-[^/]+\.scope$/.test(path) ? path : null;
}

export function readProcessAdmissionJobScope(pid, read = readFileSync) {
  try { return readJobScopePath(pid, read); } catch { return null; }
}

/** Read resources only from a dedicated scope attributable to this workload. */
function readJobScopeStat(pid, name, read) {
  const path = readJobScopePath(pid, read);
  if (!path || (pid !== undefined && path === readProcessCgroup(undefined, read))) return null;
  return read(`/sys/fs/cgroup${path}/${name}`, 'utf8');
}

export function readOwnJobScopeMemoryMax(read = readFileSync) {
  try {
    const path = readJobScopePath(undefined, read);
    if (!path) return null;
    const raw = read(`/sys/fs/cgroup${path}/memory.max`, 'utf8').trim();
    const bytes = raw === 'max' ? Infinity : Number(raw);
    if (raw !== 'max' && (!/^\d+$/u.test(raw) || !Number.isSafeInteger(bytes) || bytes <= 0)) return null;
    return { unit: basename(path), bytes };
  } catch { return null; }
}

// CPU use is busy time over a window, never an instant run-queue count: nl3
// read 69-236 runnable threads within 10 s on 2026-12-14 while 46% of its
// 128 cores were idle. Each observer advances its window only once the
// previous observation is at least `windowMs` old and returns the last
// complete window's value in between, so callers on any cadence share one
// reading without a timer of their own.
function windowedObserver(windowMs, now, measure) {
  let baseline;
  let result;
  return (...args) => {
    const at = now();
    if (baseline && at - baseline.at < windowMs) return result;
    const counters = measure.read(...args);
    if (baseline && at > baseline.at) result = measure.rate(baseline.counters, counters, at - baseline.at);
    baseline = { at, counters };
    return result;
  };
}

/** Busy host cores over the last complete window, or undefined before one. */
export function createHostCpuObserver({ cores, windowMs, read = readFileSync, now = () => Date.now() }) {
  return windowedObserver(windowMs, now, {
    read: () => {
      // user nice system idle iowait irq softirq steal
      const fields = read('/proc/stat', 'utf8').match(/^cpu +(.*)$/m)?.[1].trim().split(/\s+/).slice(0, 8).map(Number);
      if (!fields || fields.length < 8 || fields.some(value => !Number.isSafeInteger(value))) {
        throw Object.assign(new Error('Host CPU counters unavailable'), { code: 'HSTACK_CPU_OBSERVATION_UNAVAILABLE' });
      }
      const idle = fields[3] + fields[4];
      return { busy: fields.reduce((sum, value) => sum + value, 0) - idle, total: fields.reduce((sum, value) => sum + value, 0) };
    },
    rate: (before, after) => after.total > before.total
      ? Math.round(cores * Math.max(0, after.busy - before.busy) / (after.total - before.total)) : 0,
  });
}

/** Busy cores of admitted per-dispatch scopes over the same windows. These are
 * leaf scopes created without delegation; unattributable work stays in host
 * use. A scope is reported once, for its first pid, after a complete window. */
export function createJobScopeCpuObserver({ windowMs, read = readFileSync, now = () => Date.now() }) {
  let measured = new Map();
  const observe = windowedObserver(windowMs, now, {
    read: scopes => new Map([...scopes].map(scope => {
      try {
        const usage = Number(/^usage_usec +(\d+)$/m.exec(read(`/sys/fs/cgroup${scope}/cpu.stat`, 'utf8'))?.[1]);
        return [scope, Number.isSafeInteger(usage) ? usage : undefined];
      } catch { return [scope, undefined]; }
    })),
    rate: (before, after, elapsedMs) => new Map([...after].flatMap(([scope, usage]) => {
      const previous = before.get(scope);
      return usage !== undefined && previous !== undefined && usage >= previous
        ? [[scope, (usage - previous) / (elapsedMs * 1000)]] : [];
    })),
  });
  return (pids, onScope) => {
    const ownScope = readProcessCgroup(undefined, read);
    const scopeByPid = new Map();
    for (const pid of pids) {
      try {
        const scope = readJobScopePath(pid, read);
        if (scope && scope !== ownScope && ![...scopeByPid.values()].includes(scope)) scopeByPid.set(pid, scope);
      } catch {}
    }
    measured = observe(new Set(scopeByPid.values())) ?? measured;
    let cores = 0;
    for (const [pid, scope] of scopeByPid) {
      const scopeCores = measured.get(scope);
      if (scopeCores === undefined) continue;
      cores += scopeCores;
      onScope?.(pid, Math.ceil(scopeCores));
    }
    return cores;
  };
}

const WORKING_SET_STAT_PATTERNS = [/^anon +(\d+)$/m, /^shmem +(\d+)$/m, /^kernel +(\d+)$/m];

/** File cache is reclaimable. shmem is separate from anon and stays charged. */
export function readProcessJobScopeWorkingSetKiB(pid, read = readFileSync) {
  try {
    const stat = readJobScopeStat(pid, 'memory.stat', read);
    if (stat === null) return null;
    let bytes = 0;
    for (let i = 0; i < WORKING_SET_STAT_PATTERNS.length; i += 1) {
      const value = Number(WORKING_SET_STAT_PATTERNS[i].exec(stat)?.[1]);
      if (!Number.isSafeInteger(value) || value < 0) return null;
      bytes += value;
    }
    return Number.isSafeInteger(bytes) && bytes > 0 ? Math.ceil(bytes / 1024) : null;
  } catch { return null; }
}

export function readProcessJobScopeCpuUsageUsec(pid, read = readFileSync) {
  try {
    const stat = readJobScopeStat(pid, 'cpu.stat', read);
    const usage = Number(/^usage_usec +(\d+)$/m.exec(stat ?? '')?.[1]);
    return Number.isSafeInteger(usage) && usage >= 0 ? usage : null;
  } catch { return null; }
}

export function readProcessJobScopeOomCount(pid, read = readFileSync) {
  try {
    const stat = readJobScopeStat(pid, 'memory.events.local', read);
    const count = Number(/^oom +(\d+)$/m.exec(stat ?? '')?.[1]);
    return Number.isSafeInteger(count) && count >= 0 ? count : null;
  } catch { return null; }
}

export function readProcessJobScopeMemoryPeakBytes(pid, read = readFileSync) {
  try {
    const peak = readJobScopeStat(pid, 'memory.peak', read)?.trim() ?? '';
    return /^\d+$/u.test(peak) && Number.isSafeInteger(Number(peak)) ? Number(peak) : null;
  } catch { return null; }
}

export function readOwnJobScopeMemoryMeasurement(read = readFileSync) {
  const peakBytes = readProcessJobScopeMemoryPeakBytes(undefined, read);
  try {
    const events = readJobScopeStat(undefined, 'memory.events.local', read) ?? '';
    return {
      peakBytes,
      events: Object.fromEntries([...events.matchAll(/^(\w+) +(\d+)$/gm)].map(([, event, count]) => [event, Number(count)])),
    };
  } catch { return { peakBytes, events: null }; }
}

// Keep the last tenth of installed memory available for other host processes.
export function hostMemoryMarginKiB(hostTotalMemoryKiB) {
  return Math.ceil(hostTotalMemoryKiB / 10);
}

export function readLinuxHostAvailableMemoryKiB(memory = readFileSync('/proc/meminfo', 'utf8')) {
  return Number(/^MemAvailable:\s+(\d+)/m.exec(memory)?.[1]);
}

export function readLinuxRamDiskUsage() {
  try {
    const { type, bsize, blocks, bfree } = statfsSync('/dev/shm');
    // TMPFS_MAGIC. An unmounted path can still exist on the root filesystem.
    if (type !== 0x01021994 || blocks <= 0) return null;
    const usedBlocks = blocks - bfree;
    return { capacityKiB: Math.floor(blocks * bsize / 1024),
      usedKiB: Math.floor(usedBlocks * bsize / 1024),
      overWarningThreshold: usedBlocks > 0.6 * blocks };
  } catch { return null; }
}

function readFullPressureAvg10(path, optional = false) {
  try {
    const pressure = readFileSync(path, 'utf8');
    const average = /^full avg10=(\d+(?:\.\d+)?)\s/m.exec(pressure);
    return average ? Number(average[1]) : undefined;
  } catch (error) {
    if (optional || ['ENOENT', 'ENOTDIR', 'EOPNOTSUPP'].includes(error.code)) return undefined;
    throw error;
  }
}

export function readLinuxFullPressureAvg10(resource) {
  // Some workers lack I/O PSI. Keep existing I/O fallback behavior.
  return readFullPressureAvg10(`/proc/pressure/${resource}`, resource === 'io');
}

export function readLinuxHostMemory() {
  const memory = readFileSync('/proc/meminfo', 'utf8');
  const hostTotalMemoryKiB = Number(/^MemTotal:\s+(\d+)/m.exec(memory)?.[1]);
  const hostAvailableMemoryKiB = readLinuxHostAvailableMemoryKiB(memory);
  const shmemKiB = Number(/^Shmem:\s+(\d+)/m.exec(memory)?.[1] ?? 0);
  const swapTotalKiB = Number(/^SwapTotal:\s+(\d+)/m.exec(memory)?.[1] ?? 0);
  const swapFreeKiB = Number(/^SwapFree:\s+(\d+)/m.exec(memory)?.[1] ?? swapTotalKiB);
  const swapUsedKiB = Math.max(0, swapTotalKiB - swapFreeKiB);
  const swapCachedKiB = Number(/^SwapCached:\s+(\d+)/m.exec(memory)?.[1] ?? 0);
  // MemAvailable already charges resident Shmem and the resident swap cache.
  // Keep headroom for pages currently held only in swap to return to RAM.
  const swappedOutKiB = Math.max(0, swapUsedKiB - swapCachedKiB);
  // Sibling slices can stall at their own memory.high with plenty of host
  // RAM left. Admission gates on its jobs slice, with host PSI for hosts
  // without that slice or cgroup PSI. MemAvailable still bounds both cases.
  const memoryFullPressureAvg10 = readFullPressureAvg10(`${jobsSliceDirectory()}/memory.pressure`)
    ?? readLinuxFullPressureAvg10('memory');
  return { hostAvailableMemoryKiB, hostTotalMemoryKiB, shmemKiB, swapTotalKiB, swapUsedKiB, swappedOutKiB,
    ...(memoryFullPressureAvg10 === undefined ? {} : { memoryFullPressureAvg10 }) };
}

export function readLinuxAdmissionMemory({ waitingResidentMemoryKiB = 0, waitingSliceResidentMemoryKiB = 0 } = {}) {
  const hostMemory = readLinuxHostMemory();
  const { hostAvailableMemoryKiB, hostTotalMemoryKiB, swappedOutKiB } = hostMemory;
  const availableMemoryKiB = Math.max(0,
    Math.min(hostTotalMemoryKiB, hostAvailableMemoryKiB + waitingResidentMemoryKiB) - swappedOutKiB);
  const cgroup = jobsSliceDirectory();
  const readLimit = name => {
    try {
      const value = readFileSync(`${cgroup}/${name}`, 'utf8').trim();
      return value === 'max' ? Infinity : Number(value);
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return Infinity;
      throw error;
    }
  };
  const limit = Math.min(readLimit('memory.high'), readLimit('memory.max'));
  if (limit === Infinity) return { ...hostMemory, availableMemoryKiB, totalMemoryKiB: hostTotalMemoryKiB };
  // memory.high is the kernel's existing throttle boundary, not a new budget.
  // A finite limit requires its usage observation; never fall back to the host
  // when that observation is unavailable.
  const current = Number(readFileSync(`${cgroup}/memory.current`, 'utf8').trim());
  // File LRUs and reclaimable slab can be reclaimed under memory pressure.
  // Crediting only inactive_file discarded windows2's active file cache and
  // reclaimable slab (7.4 GiB, 2026-11-13). Anonymous/shmem and unevictable
  // pages stay charged. Keep both the slice limit and host MemAvailable caps.
  const stat = readFileSync(`${cgroup}/memory.stat`, 'utf8');
  const inactiveFile = Number(/^inactive_file\s+(\d+)/m.exec(stat)?.[1]);
  const activeFile = Number(/^active_file\s+(\d+)/m.exec(stat)?.[1] ?? 0);
  const reclaimableSlab = Number(/^slab_reclaimable\s+(\d+)/m.exec(stat)?.[1] ?? 0);
  const workingSet = Math.max(0, current - inactiveFile - activeFile - reclaimableSlab - waitingSliceResidentMemoryKiB * 1024);
  return { ...hostMemory, totalMemoryKiB: Math.min(hostTotalMemoryKiB, Math.floor(limit / 1024)),
    availableMemoryKiB: Math.min(availableMemoryKiB, Math.max(0, Math.floor((limit - workingSet) / 1024))) };
}
