import { readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';

export function visitLinuxProcessPathnames(processRoot, visit, { allowMissingCwd } = {}) {
  const cwd = join(processRoot, 'cwd');
  let cwdPath;
  try {
    cwdPath = readlinkSync(cwd);
  } catch (error) {
    if (error.code !== 'ENOENT' || !allowMissingCwd?.(processRoot)) throw error;
  }
  if (cwdPath !== undefined && visit(cwdPath, cwd)) return true;
  const fdRoot = join(processRoot, 'fd');
  for (const fd of readdirSync(fdRoot)) {
    const link = join(fdRoot, fd);
    try {
      if (visit(readlinkSync(link), link)) return true;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  for (const line of readFileSync(join(processRoot, 'maps'), 'utf8').split('\n')) {
    const path = /^\S+(?:\s+\S+){4}\s+(\/.*)$/.exec(line)?.[1];
    if (path && visit(path.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8))))) return true;
  }
  return false;
}

function missingProcLink(path) {
  try {
    readlinkSync(path);
    return false;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return true;
  }
}

function exitingTaskReleasedFilesystem(processRoot, individualThread) {
  const stat = readFileSync(join(processRoot, 'stat'), 'utf8');
  // The comm field can contain spaces and parentheses. The remaining fields
  // start at field 3 (state), so flags and num_threads are at indices 6 and 17.
  const closingParen = stat.lastIndexOf(')');
  if (closingParen === -1) return false;
  const fields = stat.slice(closingParen + 1).trim().split(/\s+/);
  const flags = Number(fields[6]);
  const PF_EXITING = 0x00000004;
  if (!Number.isInteger(flags) || !(flags & PF_EXITING) || (!individualThread && fields[17] !== '1')) return false;

  // Linux drops the task's fs struct during exit_fs(), after dropping its mm
  // and files. A surviving thread must also show it detached from its mount
  // namespace. A different namespace can still contain shared or inherited references.
  return missingProcLink(join(processRoot, 'root'))
    && (!individualThread || missingProcLink(join(processRoot, 'ns', 'mnt')));
}

export function linuxProcessUnits(processRoot) {
  try {
    return readFileSync(join(processRoot, 'cgroup'), 'utf8').split(/[\/\n]/)
      .filter(component => /\.(?:service|scope)$/.test(component));
  } catch (error) {
    if (!['ENOENT', 'ESRCH'].includes(error.code)) throw error;
    return [];
  }
}

function processUnit(processRoot) {
  try { return linuxProcessUnits(processRoot).at(-1) ?? 'unmanaged'; }
  catch { return 'unavailable'; }
}

export function* linuxProcesses(procRoot, ownerUid) {
  for (const pid of readdirSync(procRoot).filter(name => /^\d+$/.test(name))) {
    const root = join(procRoot, pid);
    try {
      const status = readFileSync(join(root, 'status'), 'utf8');
      const uids = /^Uid:[ \t]+(\d+)[ \t]+(\d+)[ \t]+(\d+)[ \t]+(\d+)/m.exec(status);
      if (ownerUid !== undefined && uids && !uids.slice(1).some(uid => Number(uid) === ownerUid)) continue;
      yield { pid, root, status };
    } catch (error) {
      refuseIncompleteTask(root, pid, error);
    }
  }
}

export function refuseIncompleteTask(processRoot, pid, error) {
  if (error.code === 'ESRCH') return;
  try {
    statSync(processRoot);
  } catch (statError) {
    if (statError.code === 'ENOENT' || statError.code === 'ESRCH') return;
  }
  throw Object.assign(new Error('PID ' + pid + ' unit ' + processUnit(processRoot)
    + ' pathname census unavailable (' + (error.code ?? error.message) + ')'), { code: error.code });
}

export function linuxProcessPathnameTasks(processRoot, pid, status) {
  if (/^Kthread:\s+1/m.test(status)) return [];
  if (!/^State:\s+Z/m.test(status)) return [processRoot];
  if (/^Threads:\s+1$/m.test(status)) return [];
  // The dead leader's procfs resources say nothing about surviving threads.
  const taskRoot = join(processRoot, 'task');
  const tasks = readdirSync(taskRoot).filter(name => /^\d+$/.test(name));
  if (!tasks.includes(pid) || tasks.length < 2) throw new Error('incomplete thread list');
  return tasks.filter(taskId => taskId !== pid).map(taskId => join(taskRoot, taskId));
}

export function visitLinuxProcessPathnameTask(taskRoot, visit, individualThread) {
  return visitLinuxProcessPathnames(taskRoot, visit, {
    allowMissingCwd: path => exitingTaskReleasedFilesystem(path, individualThread),
  });
}
