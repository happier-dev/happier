import { existsSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';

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

function exitingTaskReleasedFilesystem(processRoot) {
  const stat = readFileSync(join(processRoot, 'stat'), 'utf8');
  // The comm field can contain spaces and parentheses. The remaining fields
  // start at field 3 (state), so flags and num_threads are at indices 6 and 17.
  const closingParen = stat.lastIndexOf(')');
  if (closingParen === -1) return false;
  const fields = stat.slice(closingParen + 1).trim().split(/\s+/);
  const flags = Number(fields[6]);
  const PF_EXITING = 0x00000004;
  if (!Number.isInteger(flags) || !(flags & PF_EXITING) || fields[17] !== '1') return false;

  // Linux drops the task's fs struct during exit_fs(), after dropping its mm
  // and files. procfs then returns ENOENT for both cwd and root. A different
  // mount namespace alone cannot exclude inherited pathname references.
  try {
    readlinkSync(join(processRoot, 'root'));
    return false;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return true;
  }
}

function processUnit(processRoot) {
  try {
    return readFileSync(join(processRoot, 'cgroup'), 'utf8').split(/[\/\n]/)
      .findLast(component => /\.(?:service|scope)$/.test(component)) ?? 'unmanaged';
  } catch {
    return 'unavailable';
  }
}

export function assertCheckoutPathnamesUnused(checkout, procRoot = '/proc') {
  const canonical = realpathSync(checkout);
  for (const pid of readdirSync(procRoot).filter(name => /^\d+$/.test(name))) {
    const processRoot = join(procRoot, pid);
    let holdsCheckout;
    try {
      const status = readFileSync(join(processRoot, 'status'), 'utf8');
      const loneZombie = /^State:\s+Z/m.test(status) && /^Threads:\s+1$/m.test(status);
      if (loneZombie || /^Kthread:\s+1/m.test(status)) continue;
      holdsCheckout = visitLinuxProcessPathnames(processRoot, rawPath => {
        const path = rawPath.replace(/ \(deleted\)$/, '');
        return path === canonical || path.startsWith(canonical + sep);
      }, { allowMissingCwd: exitingTaskReleasedFilesystem });
    } catch (error) {
      if (error.code === 'ESRCH' || !existsSync(processRoot)) continue;
      throw new Error('PID ' + pid + ' unit ' + processUnit(processRoot)
        + ' pathname census unavailable (' + (error.code ?? error.message) + ')');
    }
    if (!holdsCheckout) continue;
    throw new Error('Checkout is in use by PID ' + pid + ' unit ' + processUnit(processRoot));
  }
}
