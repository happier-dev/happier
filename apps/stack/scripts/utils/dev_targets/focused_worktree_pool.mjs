import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { brokerAddress } from '../proc/admission_socket.mjs';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { removeOwnedDirectorySync } from '../fs/fs.mjs';
import { focusedCheckoutSeedDiskBytes } from './command_resources.mjs';

const sourceName = 'focused-source';
const scopeName = `${sourceName}.scope`;
const indexName = `${sourceName}.index`;
const linux = process.platform === 'linux';
const idleSlotName = /^checkout-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;
const legacyIdleDirectory = (parent, uid) => join(parent, `happier-focused-checkout-${uid}`);
const missingOrOccupied = error => ['ENOENT', 'EEXIST', 'ENOTEMPTY', 'EXDEV'].includes(error.code);

export const focusedSourceDirectory = scratch => join(scratch, sourceName);
export const focusedSourceScopeFile = scratch => join(scratch, scopeName);
export const focusedSourceIndexFile = scratch => join(scratch, indexName);
export const focusedSourceSeedSlot = (scratch, slot) => slot === 0 ? scratch : join(scratch, `focused-seed-${slot}`);
// The previous historical sweeper recognizes broad happier-/hstack- names
// as whole-job directories. Keep the shared container outside those prefixes.
export const focusedIdlePoolDirectory = (parent, uid = process.getuid?.()) => linux ? join(parent, `focused-checkouts-${uid}`) : null;
const isOwnedDirectory = (path, privateOnly = false, uid = process.getuid()) => {
  const info = lstatSync(path, { throwIfNoEntry: false });
  return info?.isDirectory() && info.uid === uid && (!privateOnly || (info.mode & 0o077) === 0);
};

export function focusedIdleDirectories(parent, uid = process.getuid?.()) {
  if (!linux) return [];
  const legacy = legacyIdleDirectory(parent, uid);
  const idle = isOwnedDirectory(legacy, true, uid) ? [legacy] : [];
  const pool = focusedIdlePoolDirectory(parent, uid);
  if (!isOwnedDirectory(pool, true, uid)) return idle;
  try {
    for (const name of readdirSync(pool)) {
      if (!idleSlotName.test(name)) continue;
      const slot = join(pool, name);
      if (isOwnedDirectory(slot, true, uid)) idle.push(slot);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return idle;
}
const isOwnedFile = path => {
  const info = lstatSync(path, { throwIfNoEntry: false });
  return info?.isFile() && info.uid === process.getuid();
};

function matchesWorkerStore(directory, repo) {
  const gitDir = join(directory, '.git');
  const objectDir = join(gitDir, 'objects');
  const objectInfo = join(objectDir, 'info');
  const alternatesFile = join(objectInfo, 'alternates');
  try {
    return [gitDir, objectDir, objectInfo].every(path => isOwnedDirectory(path))
      && isOwnedFile(join(gitDir, 'index')) && isOwnedFile(alternatesFile)
      && readFileSync(alternatesFile, 'utf8').trim() === join(realpathSync(repo), 'objects');
  } catch (error) {
    if (!['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) throw error;
    return false;
  }
}

export function claimFocusedWorktree(scratch, repo) {
  if (!linux || !isOwnedDirectory(scratch, true)) return false;
  const source = focusedSourceDirectory(scratch);
  for (const idle of focusedIdleDirectories(dirname(scratch))) {
    if (!matchesWorkerStore(idle, repo)) continue;
    try {
      renameSync(idle, source);
    } catch (error) {
      if (error.code === 'ENOENT') continue; // Another command took this entry.
      if (missingOrOccupied(error)) return false;
      throw error;
    }
    if (matchesWorkerStore(source, repo)) return true;
    if (!returnFocusedWorktree(scratch)) removeOwnedDirectorySync(source);
    return false;
  }
  return false;
}

function returnFocusedWorktree(scratch, parent = dirname(scratch)) {
  const source = focusedSourceDirectory(scratch);
  if (!isOwnedDirectory(source) || !isOwnedDirectory(join(source, '.git'))) return false;
  try {
    const pool = focusedIdlePoolDirectory(parent);
    try { mkdirSync(pool, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (!isOwnedDirectory(pool, true)) return false;
    chmodSync(source, 0o700);
    renameSync(source, join(pool, `checkout-${randomUUID()}`));
    return true;
  } catch (error) {
    if (!missingOrOccupied(error)) throw error;
    return false;
  }
}

/** Only completed command custody can call this after its process-reference census. */
export function publishFocusedWorktree(scratch, scope, admissionRoot) {
  const published = publishCompletedWorktree(scratch, scope);
  if (published && admissionRoot) {
    // Slot release precedes completed-scope custody. Only a returned checkout
    // can unblock this wait. Never start a broker just for this notification.
    const socket = createConnection(brokerAddress(admissionRoot));
    socket.on('error', () => socket.destroy());
    socket.end('{"kind":"focused-checkout-returned"}\n');
  }
  return published;
}

function publishCompletedWorktree(scratch, scope) {
  if (!linux || !/^happier-jobs-\d+-\d+\.scope$/u.test(scope ?? '')) return false;
  const scopeFile = focusedSourceScopeFile(scratch);
  if (!isOwnedFile(scopeFile)) return false;
  const [recordedScope, seedCount, ...extra] = readFileSync(scopeFile, 'utf8').trim().split('\n');
  if (recordedScope !== scope || extra.length) return false;
  if (seedCount === undefined) return publishFocusedSlot(scratch, dirname(scratch));
  const count = Number(seedCount);
  if (!/^\d+$/u.test(seedCount) || !focusedCheckoutSeedDiskBytes(count)) return false;
  let retained = 0;
  for (let slot = 0; slot < count; slot++) {
    try {
      if (publishFocusedSlot(focusedSourceSeedSlot(scratch, slot), dirname(scratch))) retained++;
    } catch (error) {
      console.error(`[preferred-execution] focused checkout publication unavailable (${error.code ?? error.name})`);
    }
  }
  console.error(`[exact-tree] focused checkout seed retained=${retained}/${count}`);
  return retained > 0;
}

function publishFocusedSlot(scratch, parent) {
  const indexFile = focusedSourceIndexFile(scratch);
  const source = focusedSourceDirectory(scratch);
  const gitDir = join(source, '.git');
  try {
    if (!isOwnedDirectory(scratch, true) || !isOwnedFile(indexFile) || !isOwnedDirectory(source) || !isOwnedDirectory(gitDir)) return false;
    renameSync(indexFile, join(gitDir, 'index'));
    return returnFocusedWorktree(scratch, parent);
  } catch (error) {
    if (!missingOrOccupied(error)) throw error;
    return false;
  }
}

/** Historical retirement and an admitted claimant both take the idle inode by rename. */
export function retireHistoricalFocusedWorktree(directory, expected) {
  if (!linux) return false;
  const parent = dirname(directory);
  const inPool = parent === focusedIdlePoolDirectory(dirname(parent), expected.uid) && idleSlotName.test(basename(directory));
  if (!inPool && directory !== legacyIdleDirectory(parent, expected.uid)) return false;
  const holding = mkdtempSync(join(inPool ? dirname(parent) : parent, 'hstack-focused-retired-'));
  const checkout = join(holding, sourceName);
  let removeHolding = true;
  try {
    renameSync(directory, checkout);
    const current = lstatSync(checkout);
    if (current.dev !== expected.dev || current.ino !== expected.ino) {
      // The old inode could have been claimed and a different completed
      // checkout published since the census. Keep that replacement.
      removeHolding = false;
      renameSync(checkout, directory);
      removeHolding = true;
      throw Object.assign(new Error('Focused checkout changed during reclamation'), { code: 'EAGAIN' });
    }
  } finally {
    if (removeHolding) removeOwnedDirectorySync(holding);
  }
  return true;
}
