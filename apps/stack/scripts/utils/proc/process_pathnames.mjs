import { existsSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';

export function visitLinuxProcessPathnames(processRoot, visit) {
  const cwd = join(processRoot, 'cwd');
  if (visit(readlinkSync(cwd), cwd)) return true;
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

export function assertCheckoutPathnamesUnused(checkout, procRoot = '/proc') {
  const canonical = realpathSync(checkout);
  for (const pid of readdirSync(procRoot).filter(name => /^\d+$/.test(name))) {
    const processRoot = join(procRoot, pid);
    let holdsCheckout;
    try {
      const status = readFileSync(join(processRoot, 'status'), 'utf8');
      if (/^State:\s+Z/m.test(status) || /^Kthread:\s+1/m.test(status)) continue;
      holdsCheckout = visitLinuxProcessPathnames(processRoot, rawPath => {
        const path = rawPath.replace(/ \(deleted\)$/, '');
        return path === canonical || path.startsWith(canonical + sep);
      });
    } catch (error) {
      if (error.code === 'ESRCH' || !existsSync(processRoot)) continue;
      throw new Error('PID ' + pid + ' pathname census unavailable (' + (error.code ?? error.message) + ')');
    }
    if (!holdsCheckout) continue;
    let unit;
    try {
      unit = readFileSync(join(processRoot, 'cgroup'), 'utf8').split(/[\/\n]/)
        .findLast(component => /\.(?:service|scope)$/.test(component));
    } catch {
      unit = 'unavailable';
    }
    throw new Error('Checkout is in use by PID ' + pid + ' unit ' + (unit ?? 'unmanaged'));
  }
}
