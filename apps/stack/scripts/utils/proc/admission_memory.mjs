import { readFileSync, statfsSync } from 'node:fs';
import { basename } from 'node:path';

/** Match native_process_priority.sh's user-systemd payload placement, even
 * when the broker itself runs outside the jobs slice. */
const jobsSlice = uid => `/user.slice/user-${uid}.slice/user@${uid}.service/happier.slice/happier-jobs.slice`;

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

/** Count runnable threads in admitted per-dispatch scopes. These are leaf
 * scopes created without delegation. Unattributable work stays in host load. */
export function readAdmittedRunnableThreads(pids, hostRunnable, read = readFileSync, onScope) {
  if (hostRunnable === 0 && !onScope) return 0;
  const ownScope = readProcessCgroup(undefined, read);
  const counted = new Set();
  let runnable = 0;
  for (const pid of pids) {
    let threads;
    try {
      const scope = readJobScopePath(pid, read);
      if (!scope || scope === ownScope || counted.has(scope)) continue;
      counted.add(scope);
      threads = read(`/sys/fs/cgroup${scope}/cgroup.threads`, 'utf8').trim().split('\n');
    } catch { continue; }
    let scopeRunnable = 0;
    let measured = false;
    let unreadable = false;
    for (const tid of threads) {
      if (!tid) continue;
      try {
        const stat = read(`/proc/${tid}/stat`, 'utf8');
        // comm can contain spaces and parentheses. State follows the last ') '.
        const end = stat.lastIndexOf(') ');
        if (end < 0) { unreadable = true; continue; }
        measured = true;
        if (stat[end + 2] === 'R') {
          scopeRunnable += 1;
          if (++runnable === hostRunnable && !onScope) return runnable;
        }
      } catch (error) {
        // Threads can exit between the membership and stat reads.
        if (error.code !== 'ENOENT' && error.code !== 'ESRCH') unreadable = true;
      }
    }
    if (measured && !unreadable) onScope?.(pid, scopeRunnable);
  }
  return Math.min(runnable, hostRunnable);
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

export function readLinuxAdmissionMemory({ waitingResidentMemoryKiB = 0, waitingSliceResidentMemoryKiB = 0 } = {}) {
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
  const availableMemoryKiB = Math.max(0,
    Math.min(hostTotalMemoryKiB, hostAvailableMemoryKiB + waitingResidentMemoryKiB) - swappedOutKiB);
  const hostMemory = { hostAvailableMemoryKiB, hostTotalMemoryKiB, shmemKiB, swapTotalKiB, swapUsedKiB, swappedOutKiB };
  const uid = process.getuid();
  const cgroup = `/sys/fs/cgroup${jobsSlice(uid)}`;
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
