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
const uiAssetsName = 'focused-ui-assets';
const previousUiAssets = scratch => join(scratch, `${uiAssetsName}.previous`);
const linux = process.platform === 'linux';
const idleSlotName = /^checkout-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;
const legacyIdleDirectory = (parent, uid) => join(parent, `happier-focused-checkout-${uid}`);
const missingOrOccupied = error => ['ENOENT', 'EEXIST', 'ENOTEMPTY', 'EXDEV'].includes(error.code);

export const focusedSourceDirectory = scratch => join(scratch, sourceName);
export const focusedSourceScopeFile = scratch => join(scratch, scopeName);
export const focusedSourceIndexFile = scratch => join(scratch, indexName);
export const focusedSourceSeedSlot = (scratch, slot) => slot === 0 ? scratch : join(scratch, `focused-seed-${slot}`);
export const focusedScopeCompletion = (scope, { seedCount, retainedUiAssets, dedicated }) =>
  [scope, seedCount, dedicated ? 'dedicated' : undefined, retainedUiAssets ? 'ui-assets' : undefined].filter(field => field !== undefined).join('\n');
// The previous historical sweeper recognizes broad happier-/hstack- names
// as whole-job directories. Keep the shared container outside those prefixes.
// Direct slots keep their own container, which generic claims and the broker's disk cleanup never read.
export const focusedIdlePoolDirectory = (parent, uid = process.getuid?.(), { dedicated = false } = {}) =>
  linux ? join(parent, `${dedicated ? 'focused-direct-checkouts' : 'focused-checkouts'}-${uid}`) : null;
const isOwnedDirectory = (path, privateOnly = false, uid = process.getuid()) => {
  const info = lstatSync(path, { throwIfNoEntry: false });
  return info?.isDirectory() && info.uid === uid && (!privateOnly || (info.mode & 0o077) === 0);
};

export function focusedIdleDirectories(parent, uid = process.getuid?.(), { dedicated = false } = {}) {
  if (!linux) return [];
  const legacy = legacyIdleDirectory(parent, uid);
  const idle = !dedicated && isOwnedDirectory(legacy, true, uid) ? [legacy] : [];
  const pool = focusedIdlePoolDirectory(parent, uid, { dedicated });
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

export function focusedUiAssetPreparation(scratch, installIdentity) {
  return { directory: join(scratch, `${uiAssetsName}.next`), previousDirectory: previousUiAssets(scratch),
    retain: true, installIdentity };
}

/** Park only the previous capture or the new preparation result, before the payload runs. */
export function retainFocusedUiAssets(scratch, prepared) {
  try {
    const capture = [prepared?.directory, previousUiAssets(scratch)].find(path => path && isOwnedDirectory(path));
    if (!capture) return false;
    chmodSync(capture, 0o700);
    renameSync(capture, join(scratch, uiAssetsName));
    return true;
  } catch (error) {
    console.error(`[exact-tree] could not retain focused UI assets (${error.code ?? error.name})`);
    return false;
  }
}

export function claimFocusedWorktree(scratch, repo, { dedicated = false } = {}) {
  if (!linux || !isOwnedDirectory(scratch, true)) return false;
  const source = focusedSourceDirectory(scratch);
  const parent = dirname(scratch);
  const pool = focusedIdlePoolDirectory(parent, undefined, { dedicated });
  for (const idle of focusedIdleDirectories(parent, undefined, { dedicated })) {
    // Older entries are flat. Only a new entry with no root .git can carry
    // sibling assets, so a payload-written directory inside a flat checkout
    // never supplies a capture.
    const bundled = dirname(idle) === pool
      && !lstatSync(join(idle, '.git'), { throwIfNoEntry: false });
    if (!matchesWorkerStore(bundled ? focusedSourceDirectory(idle) : idle, repo)) continue;
    const target = bundled ? join(scratch, 'focused-claimed-checkout') : source;
    try {
      renameSync(idle, target);
    } catch (error) {
      if (error.code === 'ENOENT') continue; // Another command took this entry.
      if (missingOrOccupied(error)) return false;
      throw error;
    }
    const checkout = bundled ? focusedSourceDirectory(target) : target;
    if (!matchesWorkerStore(checkout, repo)) {
      if (bundled || !returnFocusedWorktree(scratch, parent, { dedicated })) removeOwnedDirectorySync(target);
      return false;
    }
    if (bundled) {
      renameSync(checkout, source);
      const assets = join(target, uiAssetsName);
      if (isOwnedDirectory(assets, true)) renameSync(assets, previousUiAssets(scratch));
    }
    return true;
  }
  return false;
}

function returnFocusedWorktree(scratch, parent, { dedicated, withUiAssets }) {
  const source = focusedSourceDirectory(scratch);
  if (!isOwnedDirectory(source) || !isOwnedDirectory(join(source, '.git'))) return false;
  try {
    const pool = focusedIdlePoolDirectory(parent, undefined, { dedicated });
    try { mkdirSync(pool, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (!isOwnedDirectory(pool, true)) return false;
    chmodSync(source, 0o700);
    const destination = join(pool, `checkout-${randomUUID()}`);
    const assets = join(scratch, uiAssetsName);
    if (withUiAssets && isOwnedDirectory(assets, true)) {
      // The completed scope can no longer modify either sibling. Move the
      // pair into the pool together and keep its existing pressure lifecycle.
      const publication = mkdtempSync(join(scratch, 'focused-publication-'));
      renameSync(source, focusedSourceDirectory(publication));
      renameSync(assets, join(publication, uiAssetsName));
      renameSync(publication, destination);
    } else {
      renameSync(source, destination);
    }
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
  const [recordedScope, ...fields] = readFileSync(scopeFile, 'utf8').trim().split('\n');
  const dedicated = fields[0] === 'dedicated';
  const [mode, assets, ...extra] = dedicated ? fields.slice(1) : fields;
  if (recordedScope !== scope || extra.length) return false;
  const parent = dirname(scratch);
  if (mode === undefined || mode === 'ui-assets') {
    return assets === undefined && publishFocusedSlot(scratch, parent, { dedicated, withUiAssets: mode === 'ui-assets' });
  }
  if (dedicated || (assets !== undefined && assets !== 'ui-assets')) return false;
  const seedCount = mode;
  const count = Number(seedCount);
  if (!/^\d+$/u.test(seedCount) || !focusedCheckoutSeedDiskBytes(count)) return false;
  let retained = 0;
  for (let slot = 0; slot < count; slot++) {
    try {
      if (publishFocusedSlot(focusedSourceSeedSlot(scratch, slot), parent, { withUiAssets: slot === 0 && assets === 'ui-assets' })) retained++;
    } catch (error) {
      console.error(`[preferred-execution] focused checkout publication unavailable (${error.code ?? error.name})`);
    }
  }
  console.error(`[exact-tree] focused checkout seed retained=${retained}/${count}`);
  return retained > 0;
}

function publishFocusedSlot(scratch, parent, options) {
  const indexFile = focusedSourceIndexFile(scratch);
  const source = focusedSourceDirectory(scratch);
  const gitDir = join(source, '.git');
  try {
    if (!isOwnedDirectory(scratch, true) || !isOwnedFile(indexFile) || !isOwnedDirectory(source) || !isOwnedDirectory(gitDir)) return false;
    renameSync(indexFile, join(gitDir, 'index'));
    return returnFocusedWorktree(scratch, parent, options);
  } catch (error) {
    if (!missingOrOccupied(error)) throw error;
    return false;
  }
}

/** Historical retirement and an admitted claimant both take the idle inode by rename. */
export function retireHistoricalFocusedWorktree(directory, expected) {
  if (!linux) return false;
  const parent = dirname(directory);
  const inPool = idleSlotName.test(basename(directory)) && [false, true].some(dedicated =>
    parent === focusedIdlePoolDirectory(dirname(parent), expected.uid, { dedicated }));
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
