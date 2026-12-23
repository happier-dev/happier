import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const SLOW_SCAN_BACKOFF_MULTIPLIER = 4;
const WINDOWS_PROCESS_QUERY_ARGS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ESRCH') {
      return false;
    }
    return true;
  }
}

function isProcessGroupAlive(groupId) {
  if (!Number.isInteger(groupId) || groupId <= 0) return false;
  try {
    process.kill(-groupId, 0);
    return true;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ESRCH') {
      return false;
    }
    return true;
  }
}

function tryKillPid(pid, signal) {
  try {
    process.kill(pid, signal);
    return true;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ESRCH') return true;
    return false;
  }
}

function taskkillTree(pid) {
  const command = process.env.COMSPEC || 'cmd.exe';
  const result = spawnSync(command, ['/d', '/s', '/c', `taskkill /PID ${pid} /T /F`], {
    stdio: 'ignore',
  });
  return (result.status ?? 1) === 0;
}

function isNumericProcEntry(name) {
  return /^\d+$/.test(name);
}

function parseProcChildrenText(text) {
  if (typeof text !== 'string') return [];
  const trimmed = text.trim();
  if (!trimmed) return [];
  const childPids = [];
  for (const token of trimmed.split(/\s+/)) {
    const childPid = Number.parseInt(token, 10);
    if (Number.isInteger(childPid) && childPid > 0) {
      childPids.push(childPid);
    }
  }
  return childPids;
}

function parseProcStatPgid(statText) {
  if (typeof statText !== 'string') return undefined;
  // The comm field in /proc/<pid>/stat is enclosed in parentheses and can contain
  // spaces, newlines, or parentheses. Fields after the final ')' start at state (3),
  // followed by ppid (4) and pgrp/pgid (5).
  const closeParen = statText.lastIndexOf(')');
  if (closeParen === -1) return undefined;
  const fields = statText.slice(closeParen + 1).trim().split(/\s+/);
  const pgid = Number.parseInt(fields[2] ?? '', 10);
  return Number.isInteger(pgid) && pgid > 0 ? pgid : undefined;
}

function readLinuxDirectChildPidsSync(pid, procRoot = '/proc') {
  const taskDir = join(procRoot, String(pid), 'task');
  let taskEntries;
  try {
    taskEntries = readdirSync(taskDir);
  } catch {
    return [];
  }

  const childPids = [];
  for (const tid of taskEntries) {
    if (!isNumericProcEntry(tid)) continue;
    try {
      const raw = readFileSync(join(taskDir, tid, 'children'), 'utf8');
      for (const childPid of parseProcChildrenText(raw)) {
        childPids.push(childPid);
      }
    } catch {
      // Task may have exited between readdir and readFile.
    }
  }
  return childPids;
}

async function readLinuxDirectChildPidsAsync(pid, procRoot = '/proc') {
  const taskDir = join(procRoot, String(pid), 'task');
  let taskEntries;
  try {
    taskEntries = await readdir(taskDir);
  } catch {
    return [];
  }

  const numericTids = taskEntries.filter(isNumericProcEntry);
  if (numericTids.length === 0) return [];

  const perTaskChildren = await Promise.all(
    numericTids.map(async (tid) => {
      try {
        return parseProcChildrenText(await readFile(join(taskDir, tid, 'children'), 'utf8'));
      } catch {
        return [];
      }
    }),
  );

  const childPids = [];
  for (const list of perTaskChildren) {
    for (const childPid of list) {
      childPids.push(childPid);
    }
  }
  return childPids;
}

function readLinuxProcessPgidSync(pid, procRoot = '/proc') {
  try {
    return parseProcStatPgid(readFileSync(join(procRoot, String(pid), 'stat'), 'utf8'));
  } catch {
    return undefined;
  }
}

async function readLinuxProcessPgidAsync(pid, procRoot = '/proc') {
  try {
    return parseProcStatPgid(await readFile(join(procRoot, String(pid), 'stat'), 'utf8'));
  } catch {
    return undefined;
  }
}

function collectLinuxDescendantPidsSync(rootPid, procRoot = '/proc') {
  const descendants = new Set();
  const queue = readLinuxDirectChildPidsSync(rootPid, procRoot);
  let cursor = 0;
  while (cursor < queue.length) {
    const pid = queue[cursor++];
    if (!Number.isInteger(pid) || pid <= 0 || pid === rootPid || descendants.has(pid)) continue;
    descendants.add(pid);
    for (const childPid of readLinuxDirectChildPidsSync(pid, procRoot)) {
      if (childPid !== rootPid && !descendants.has(childPid)) {
        queue.push(childPid);
      }
    }
  }
  return [...descendants];
}

async function collectLinuxDescendantPidsAsync(rootPid, procRoot = '/proc') {
  const descendants = new Set();
  let frontier = await readLinuxDirectChildPidsAsync(rootPid, procRoot);
  while (frontier.length > 0) {
    const batch = [];
    for (const pid of frontier) {
      if (!Number.isInteger(pid) || pid <= 0 || pid === rootPid || descendants.has(pid)) continue;
      descendants.add(pid);
      batch.push(pid);
    }
    if (batch.length === 0) break;
    const nested = await Promise.all(batch.map((pid) => readLinuxDirectChildPidsAsync(pid, procRoot)));
    frontier = [];
    for (const children of nested) {
      for (const childPid of children) {
        if (childPid !== rootPid && !descendants.has(childPid)) {
          frontier.push(childPid);
        }
      }
    }
  }
  return [...descendants];
}

function parseUnixProcessTable(stdout) {
  if (typeof stdout !== 'string' || stdout.length === 0) return [];
  const entries = [];
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const [pidText, ppidText, pgidText] = trimmed.split(/\s+/, 3);
    const pid = Number.parseInt(pidText ?? '', 10);
    const ppid = Number.parseInt(ppidText ?? '', 10);
    const pgid = Number.parseInt(pgidText ?? '', 10);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || !Number.isInteger(pgid) || pid <= 0 || pgid <= 0) continue;
    entries.push({ pid, ppid, pgid });
  }
  return entries;
}

function listUnixProcesses(spawnProcessList = spawnSync) {
  const result = spawnProcessList('ps', ['-axo', 'pid=,ppid=,pgid='], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });

  if (result.status !== 0 || typeof result.stdout !== 'string' || result.stdout.length === 0) {
    return [];
  }

  return parseUnixProcessTable(result.stdout);
}

function defaultSpawnUnixProcessListAsync(command, args, options) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { stdio: options?.stdio ?? ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve({ status: null, stdout: '' });
      return;
    }

    const chunks = [];
    child.stdout?.on('data', (chunk) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    });
    child.once('error', () => {
      resolve({ status: null, stdout: '' });
    });
    child.once('close', (code) => {
      resolve({
        status: typeof code === 'number' ? code : null,
        stdout: Buffer.concat(chunks).toString('utf8'),
      });
    });
  });
}

async function listUnixProcessesAsync(spawnProcessListAsync = defaultSpawnUnixProcessListAsync) {
  const result = await spawnProcessListAsync('ps', ['-axo', 'pid=,ppid=,pgid='], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });

  if (!result || result.status !== 0 || typeof result.stdout !== 'string' || result.stdout.length === 0) {
    return [];
  }

  return parseUnixProcessTable(result.stdout);
}

function listWindowsProcesses(spawnProcessList = spawnSync) {
  const result = spawnProcessList(
    'powershell.exe',
    [
      ...WINDOWS_PROCESS_QUERY_ARGS,
      "$ErrorActionPreference='Stop'; $p=@(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId); ConvertTo-Json -Compress -InputObject $p",
    ],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    },
  );

  if (result.status !== 0 || typeof result.stdout !== 'string' || result.stdout.length === 0) {
    throw new Error('Unable to inspect the Windows process tree with PowerShell Get-CimInstance');
  }

  let parsed;
  try {
    parsed = JSON.parse(result.stdout.replace(/^\uFEFF/u, '').trim());
  } catch (error) {
    throw new Error(
      `Unable to parse the Windows process tree: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const entries = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const pid = Number(row.ProcessId);
    const ppid = Number(row.ParentProcessId);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || pid <= 0 || ppid < 0) continue;
    entries.push({ pid, ppid, pgid: pid });
  }
  return entries;
}

function collectDescendantsFromSnapshot(rootPid, snapshot) {
  const childrenByParent = new Map();
  for (const entry of snapshot) {
    if (entry.ppid <= 0) continue;
    const children = childrenByParent.get(entry.ppid);
    if (children) {
      children.push(entry.pid);
    } else {
      childrenByParent.set(entry.ppid, [entry.pid]);
    }
  }

  const descendants = new Set();
  const queue = [...(childrenByParent.get(rootPid) ?? [])];
  let cursor = 0;
  while (cursor < queue.length) {
    const pid = queue[cursor++];
    if (typeof pid !== 'number' || pid <= 0 || pid === rootPid || descendants.has(pid)) continue;
    descendants.add(pid);
    const children = childrenByParent.get(pid);
    if (children) queue.push(...children);
  }

  return [...descendants];
}

export function collectDescendantPids(rootPid, options = {}) {
  if (!Number.isInteger(rootPid) || rootPid <= 0) return [];

  const platform = options.platform ?? process.platform;
  if (platform === 'linux') {
    return collectLinuxDescendantPidsSync(rootPid, options.procRoot ?? '/proc');
  }
  if (platform === 'win32') {
    return collectDescendantsFromSnapshot(rootPid, listWindowsProcesses(options.spawnProcessList));
  }
  return collectDescendantsFromSnapshot(rootPid, listUnixProcesses(options.spawnProcessList));
}

export async function collectDescendantPidsAsync(rootPid, options = {}) {
  if (!Number.isInteger(rootPid) || rootPid <= 0) return [];

  const platform = options.platform ?? process.platform;
  if (platform === 'linux') {
    return await collectLinuxDescendantPidsAsync(rootPid, options.procRoot ?? '/proc');
  }
  if (platform === 'win32') {
    return collectDescendantsFromSnapshot(rootPid, listWindowsProcesses(options.spawnProcessList));
  }
  return collectDescendantsFromSnapshot(rootPid, await listUnixProcessesAsync(options.spawnProcessListAsync));
}

function signalProcessGroup(groupId, signal) {
  if (!Number.isInteger(groupId) || groupId <= 0) return false;
  try {
    process.kill(-groupId, signal);
    return true;
  } catch {
    return false;
  }
}

function buildRootSet(rootPid, additionalPids) {
  const roots = new Set();
  if (Number.isInteger(rootPid) && rootPid > 0) roots.add(rootPid);
  for (const pid of additionalPids) {
    if (Number.isInteger(pid) && pid > 0) roots.add(pid);
  }
  return roots;
}

function buildGroupIdsForTargets(roots, groupByPid) {
  const groupIds = new Set();
  for (const currentRootPid of roots) {
    if (!Number.isInteger(currentRootPid) || currentRootPid <= 0) continue;
    const pgid = groupByPid.get(currentRootPid);
    if (pgid && pgid > 0 && pgid === currentRootPid) {
      groupIds.add(pgid);
      continue;
    }
    // Detached wrappers use the child pid as the process-group id on Unix. Preserve
    // that fallback even after the root process exits so orphaned descendants can be reaped.
    groupIds.add(currentRootPid);
  }
  for (const [pid, pgid] of groupByPid) {
    if (pgid && pgid > 0 && pgid === pid) {
      groupIds.add(pgid);
    }
  }
  groupIds.delete(process.pid);
  return groupIds;
}

function collectLinuxTreeTargetsSync(roots, procRoot = '/proc') {
  const pids = new Set();
  const queue = [...roots];
  let cursor = 0;
  while (cursor < queue.length) {
    const pid = queue[cursor++];
    if (!Number.isInteger(pid) || pid <= 0 || pids.has(pid)) continue;
    pids.add(pid);
    for (const childPid of readLinuxDirectChildPidsSync(pid, procRoot)) {
      if (!pids.has(childPid)) queue.push(childPid);
    }
  }

  const groupByPid = new Map();
  for (const pid of pids) {
    groupByPid.set(pid, readLinuxProcessPgidSync(pid, procRoot));
  }
  const groupIds = buildGroupIdsForTargets(roots, groupByPid);
  return { groupByPid, groupIds: [...groupIds] };
}

async function collectLinuxTreeTargetsAsync(roots, procRoot = '/proc') {
  const pids = new Set();
  let frontier = [...roots];
  while (frontier.length > 0) {
    const batch = [];
    for (const pid of frontier) {
      if (!Number.isInteger(pid) || pid <= 0 || pids.has(pid)) continue;
      pids.add(pid);
      batch.push(pid);
    }
    if (batch.length === 0) break;
    const nested = await Promise.all(batch.map((pid) => readLinuxDirectChildPidsAsync(pid, procRoot)));
    frontier = [];
    for (const children of nested) {
      for (const childPid of children) {
        if (!pids.has(childPid)) frontier.push(childPid);
      }
    }
  }

  const pidList = [...pids];
  const pgids = await Promise.all(pidList.map((pid) => readLinuxProcessPgidAsync(pid, procRoot)));
  const groupByPid = new Map();
  for (let i = 0; i < pidList.length; i += 1) {
    groupByPid.set(pidList[i], pgids[i]);
  }
  const groupIds = buildGroupIdsForTargets(roots, groupByPid);
  return { groupByPid, groupIds: [...groupIds] };
}

function collectUnixTreeTargetsFromSnapshot(roots, snapshot) {
  const byPid = new Map(snapshot.map((entry) => [entry.pid, entry]));
  const childrenByParent = new Map();

  for (const entry of snapshot) {
    if (entry.ppid <= 0) continue;
    const children = childrenByParent.get(entry.ppid);
    if (children) {
      children.push(entry.pid);
    } else {
      childrenByParent.set(entry.ppid, [entry.pid]);
    }
  }

  const pids = new Set();
  const queue = [...roots];
  let cursor = 0;
  while (cursor < queue.length) {
    const pid = queue[cursor++];
    if (typeof pid !== 'number' || pid <= 0 || pids.has(pid)) continue;
    pids.add(pid);
    const children = childrenByParent.get(pid);
    if (children) queue.push(...children);
  }

  const groupByPid = new Map([...pids].map((pid) => [pid, byPid.get(pid)?.pgid]));
  const groupIds = buildGroupIdsForTargets(roots, groupByPid);

  for (const entry of snapshot) {
    if (groupIds.has(entry.pgid)) {
      pids.add(entry.pid);
      groupByPid.set(entry.pid, entry.pgid);
    }
  }

  return {
    groupByPid,
    groupIds: [...groupIds],
  };
}

async function collectUnixTreeTargetsAsync(roots, options) {
  if (options.platform === 'linux') {
    return await collectLinuxTreeTargetsAsync(roots, options.procRoot ?? '/proc');
  }
  const snapshot = await listUnixProcessesAsync(options.spawnProcessListAsync);
  return collectUnixTreeTargetsFromSnapshot(roots, snapshot);
}

function mergeTrackedTargets(trackedGroupByPid, trackedGroupIds, nextTargets) {
  for (const [pid, pgid] of nextTargets.groupByPid) {
    const existing = trackedGroupByPid.get(pid);
    trackedGroupByPid.set(pid, pgid ?? existing);
  }
  for (const groupId of nextTargets.groupIds) {
    trackedGroupIds.add(groupId);
  }
  return {
    groupByPid: trackedGroupByPid,
    groupIds: [...trackedGroupIds],
  };
}

function signalTargets(targets, signal) {
  const signaledGroups = new Set(targets.groupIds.filter((groupId) => signalProcessGroup(groupId, signal)));
  const orderedPids = [...targets.groupByPid.keys()].sort((left, right) => right - left);
  for (const pid of orderedPids) {
    const groupId = targets.groupByPid.get(pid);
    if (groupId === undefined || !signaledGroups.has(groupId)) {
      tryKillPid(pid, signal);
    }
  }
}

function allTargetsStopped(targets) {
  for (const pid of targets.groupByPid.keys()) {
    if (isProcessAlive(pid)) return false;
  }
  for (const groupId of targets.groupIds) {
    if (isProcessGroupAlive(groupId)) return false;
  }
  return true;
}

export async function terminateProcessTreeByPid(pid, options = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return;

  const platform = options.platform ?? process.platform;
  const procRoot = options.procRoot ?? '/proc';
  const graceMsRaw = options.graceMs;
  const pollMsRaw = options.pollMs;
  const skipAliveCheck = options.skipAliveCheck === true;
  const additionalPids = Array.isArray(options.additionalPids) ? options.additionalPids : [];
  const graceMs = typeof graceMsRaw === 'number' && Number.isInteger(graceMsRaw) && graceMsRaw >= 0 ? graceMsRaw : 10_000;
  const pollMs = typeof pollMsRaw === 'number' && Number.isInteger(pollMsRaw) && pollMsRaw > 0 ? pollMsRaw : 100;

  if (!skipAliveCheck && !isProcessAlive(pid) && additionalPids.every((extraPid) => !isProcessAlive(extraPid))) return;

  if (platform === 'win32') {
    const rootStopped = taskkillTree(pid);
    for (const extraPid of additionalPids) {
      const descendantStopped = taskkillTree(extraPid);
      if (!descendantStopped && isProcessAlive(extraPid)) {
        throw new Error(`Failed to terminate Windows descendant process ${extraPid}`);
      }
    }
    if (!rootStopped && isProcessAlive(pid)) {
      throw new Error(`Failed to terminate Windows process tree ${pid}`);
    }
    return;
  }

  const roots = buildRootSet(pid, additionalPids);
  const trackedGroupByPid = new Map();
  const trackedGroupIds = new Set();
  const readerOptions = {
    platform,
    procRoot,
    spawnProcessListAsync: options.spawnProcessListAsync,
  };

  // Deliver the initial SIGTERM synchronously before the first await so process.on('exit')
  // cleanup handlers still signal the tree even after the event loop stops turning.
  if (platform === 'linux') {
    const initialTargets = mergeTrackedTargets(
      trackedGroupByPid,
      trackedGroupIds,
      collectLinuxTreeTargetsSync(roots, procRoot),
    );
    signalTargets(initialTargets, 'SIGTERM');
    if (graceMs === 0) {
      if (allTargetsStopped(initialTargets)) return;
      signalTargets(initialTargets, 'SIGKILL');
    }
  } else {
    const immediateTargets = mergeTrackedTargets(trackedGroupByPid, trackedGroupIds, {
      groupByPid: new Map([...roots].map((root) => [root, undefined])),
      groupIds: [...roots].filter((root) => root !== process.pid),
    });
    signalTargets(immediateTargets, 'SIGTERM');
    const discoveredTargets = mergeTrackedTargets(
      trackedGroupByPid,
      trackedGroupIds,
      await collectUnixTreeTargetsAsync(roots, readerOptions),
    );
    signalTargets(discoveredTargets, 'SIGTERM');
  }

  const startedAt = Date.now();
  while (Date.now() - startedAt < graceMs) {
    const scanStartedAt = Date.now();
    const targets = mergeTrackedTargets(
      trackedGroupByPid,
      trackedGroupIds,
      await collectUnixTreeTargetsAsync(roots, readerOptions),
    );
    if (allTargetsStopped(targets)) return;
    const scanDurationMs = Math.max(0, Date.now() - scanStartedAt);
    const remainingMs = graceMs - (Date.now() - startedAt);
    if (remainingMs <= 0) break;
    await sleep(Math.min(remainingMs, Math.max(pollMs, scanDurationMs * SLOW_SCAN_BACKOFF_MULTIPLIER)));
  }

  if (platform !== 'linux' || graceMs > 0) {
    const killTargets = mergeTrackedTargets(
      trackedGroupByPid,
      trackedGroupIds,
      await collectUnixTreeTargetsAsync(roots, readerOptions),
    );
    if (allTargetsStopped(killTargets)) return;
    signalTargets(killTargets, 'SIGKILL');
  }

  const killDeadline = Date.now() + Math.max(250, pollMs * 4);
  while (Date.now() < killDeadline) {
    const scanStartedAt = Date.now();
    const targets = mergeTrackedTargets(
      trackedGroupByPid,
      trackedGroupIds,
      await collectUnixTreeTargetsAsync(roots, readerOptions),
    );
    if (allTargetsStopped(targets)) return;
    const scanDurationMs = Math.max(0, Date.now() - scanStartedAt);
    const remainingMs = killDeadline - Date.now();
    if (remainingMs <= 0) break;
    await sleep(Math.min(remainingMs, Math.max(pollMs, scanDurationMs * SLOW_SCAN_BACKOFF_MULTIPLIER)));
  }
}
