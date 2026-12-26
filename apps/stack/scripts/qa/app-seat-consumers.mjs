import { readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

function missingIsAbsent(read, absent) {
  try { return read(); }
  catch (error) {
    if (['ENOENT', 'ESRCH'].includes(error.code)) return absent;
    throw error;
  }
}

function isWithin(path, directory) {
  return path === directory || path.startsWith(directory + sep);
}

function readOrigins(seat) {
  return missingIsAbsent(() => readFileSync(join(seat, 'urls'), 'utf8').trim().split(/\s+/), []);
}

function commandPath(arg) {
  const value = arg.replace(/^--[^=]+=/, '');
  if (value.startsWith('file:///')) {
    try { return fileURLToPath(value); }
    catch { return null; }
  }
  return isAbsolute(value) ? value : null;
}

function commandOrigin(arg) {
  const value = arg.replace(/^--[^=]+=/, '');
  if (!/^https?:\/\//i.test(value)) return null;
  return URL.parse(value)?.origin ?? null;
}

function dependencyLinkUsesCheckout(path, checkout) {
  const link = missingIsAbsent(() => readlinkSync(path), null);
  return link !== null && (isWithin(resolve(path, '..', link), checkout)
    || isWithin(missingIsAbsent(() => realpathSync(path), path), checkout));
}

function dependencyMountUsesCheckout(modules, checkout, scoped = false) {
  const target = missingIsAbsent(() => realpathSync(modules), null);
  if (target === null) return false;
  if (isWithin(target, checkout)) return true;
  const entries = missingIsAbsent(() => readdirSync(modules, { withFileTypes: true }), []);
  return entries.some(entry => {
    const path = join(modules, entry.name);
    if (entry.isSymbolicLink()) return dependencyLinkUsesCheckout(path, checkout);
    return !scoped && entry.isDirectory() && entry.name.startsWith('@')
      && dependencyMountUsesCheckout(path, checkout, true);
  });
}

export function* findSeatConsumers({ seat, ownerUid, ownUnits, procRoot }, {
  linuxProcesses, linuxProcessUnits, linuxProcessPathnameTasks, visitLinuxProcessPathnameTask, refuseIncompleteTask,
}) {
  const checkout = missingIsAbsent(() => realpathSync(join(seat, 'checkout')), null);
  const endpoints = new Set(readOrigins(seat).slice(0, 2).map(commandOrigin).filter(Boolean));
  if (!checkout && !endpoints.size) return;
  const bundleMatches = new Map();
  const usesCheckout = rawPath => {
    if (!checkout || !rawPath) return false;
    const path = rawPath.replace(/ \(deleted\)$/, '');
    if (isWithin(path, checkout)) return true;
    const root = /^(.*\/source-bundles\/(?:\.retired-)?(?:runtime|bundle)-[^/]+)(?:\/|$)/.exec(path)?.[1];
    if (!root) return false;
    if (!bundleMatches.has(root)) {
      bundleMatches.set(root, ['', 'apps/server', 'apps/cli', 'packages'].some(scope =>
        dependencyMountUsesCheckout(join(root, scope, 'node_modules'), checkout)));
    }
    return bundleMatches.get(root);
  };
  for (const { pid, root, status } of linuxProcesses(procRoot, ownerUid)) {
    let units, tasks;
    try {
      units = linuxProcessUnits(root);
      if (units.some(unit => ownUnits.includes(unit))) continue;
      tasks = linuxProcessPathnameTasks(root, pid, status);
    } catch (error) {
      refuseIncompleteTask(root, pid, error);
      continue;
    }
    const seatUnitPattern = /^app-seat-([a-z0-9-]+)-(?:server|metro)\.service$/;
    const seatUnit = units.find(unit => seatUnitPattern.test(unit));
    const peerSeat = seatUnit && seatUnitPattern.exec(seatUnit)[1];
    for (const task of tasks) {
      const consumer = resource => ({ pid: basename(task), unit: seatUnit ?? units.at(-1), resource });
      try {
        const args = missingIsAbsent(() => readFileSync(join(task, 'cmdline'), 'utf8').split('\0'), []);
        if (endpoints.size && (args.some(arg => endpoints.has(commandOrigin(arg)))
          || (peerSeat && endpoints.has(commandOrigin(readOrigins(join(seat, '..', peerSeat))[2] ?? ''))))) {
          yield consumer('endpoint');
          break;
        }
        if (checkout && (args.some(arg => usesCheckout(commandPath(arg)))
          || visitLinuxProcessPathnameTask(task, usesCheckout, task !== root))) {
          yield consumer('checkout');
          break;
        }
      } catch (error) {
        refuseIncompleteTask(task, basename(task), error);
      }
    }
  }
}
