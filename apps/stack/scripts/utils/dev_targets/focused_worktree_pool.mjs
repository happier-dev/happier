import { chmodSync, lstatSync, mkdtempSync, readFileSync, realpathSync, renameSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { removeOwnedDirectorySync } from '../fs/fs.mjs';

const sourceName = 'focused-source';
const scopeName = `${sourceName}.scope`;
const indexName = `${sourceName}.index`;
const idleName = process.platform === 'linux' ? `happier-focused-checkout-${process.getuid()}` : undefined;
const missingOrOccupied = error => ['ENOENT', 'EEXIST', 'ENOTEMPTY', 'EXDEV'].includes(error.code);

export const focusedSourceDirectory = scratch => join(scratch, sourceName);
export const focusedSourceScopeFile = scratch => join(scratch, scopeName);
export const focusedSourceIndexFile = scratch => join(scratch, indexName);
export const focusedIdleDirectory = parent => idleName && join(parent, idleName);
const isOwnedDirectory = (path, privateOnly = false) => {
  const info = lstatSync(path, { throwIfNoEntry: false });
  return info?.isDirectory() && info.uid === process.getuid() && (!privateOnly || (info.mode & 0o077) === 0);
};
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

function hasFocusedWorktree(scratch, repo) {
  const idle = focusedIdleDirectory(dirname(scratch));
  return Boolean(idle && isOwnedDirectory(scratch, true) && isOwnedDirectory(idle, true) && matchesWorkerStore(idle, repo));
}

export function claimFocusedWorktree(scratch, repo) {
  if (!hasFocusedWorktree(scratch, repo)) return false;
  const idle = focusedIdleDirectory(dirname(scratch));
  const source = focusedSourceDirectory(scratch);
  try {
    renameSync(idle, source);
    if (matchesWorkerStore(source, repo)) return true;
    if (!returnFocusedWorktree(scratch)) removeOwnedDirectorySync(source);
    return false;
  } catch (error) {
    if (missingOrOccupied(error)) return false;
    throw error;
  }
}

function returnFocusedWorktree(scratch) {
  const source = focusedSourceDirectory(scratch);
  if (!isOwnedDirectory(source) || !isOwnedDirectory(join(source, '.git'))) return false;
  try {
    chmodSync(source, 0o700);
    renameSync(source, focusedIdleDirectory(dirname(scratch)));
    return true;
  } catch (error) {
    if (!missingOrOccupied(error)) throw error;
    return false;
  }
}

/** Only completed command custody can call this after its process-reference census. */
export function publishFocusedWorktree(scratch, scope) {
  if (!idleName || !/^happier-jobs-\d+-\d+\.scope$/u.test(scope ?? '')) return false;
  const scopeFile = focusedSourceScopeFile(scratch);
  const indexFile = focusedSourceIndexFile(scratch);
  const source = focusedSourceDirectory(scratch);
  const gitDir = join(source, '.git');
  try {
    if (!isOwnedFile(scopeFile) || !isOwnedFile(indexFile) || !isOwnedDirectory(source) || !isOwnedDirectory(gitDir)) return false;
    if (readFileSync(scopeFile, 'utf8').trim() !== scope) return false;
    renameSync(indexFile, join(gitDir, 'index'));
    return returnFocusedWorktree(scratch);
  } catch (error) {
    if (!missingOrOccupied(error)) throw error;
    return false;
  }
}

/** Historical retirement and an admitted claimant both take the idle inode by rename. */
export function retireHistoricalFocusedWorktree(directory, expected) {
  if (basename(directory) !== idleName) return false;
  const holding = mkdtempSync(join(dirname(directory), 'hstack-focused-retired-'));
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
