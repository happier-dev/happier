import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { lstat, rm, unlink } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { readProcessHostIdentitySync, readProcessInstanceFingerprintSync } from './processInstance.mjs';
import { writeExclusiveSecureFileSync } from './secureFileSync.mjs';

const readPidNamespace = () => process.platform === 'linux' ? readProcessHostIdentitySync()?.pidNamespace ?? undefined : undefined;

export function validateHappierTempDirPurpose(purpose) {
  if (!purpose || purpose === '.' || purpose === '..' || /[/\\\0]/u.test(purpose)) throw new Error('Invalid temporary directory purpose');
}

const namespaceName = suffix => `happier-${suffix}`;
function namespaceRoot(root, suffix) {
  let parent = root;
  try { parent = realpathSync(root); } catch { /* Unavailable parent stays lexical. */ }
  return join(parent, namespaceName(suffix));
}

export function getHappierTempRoot(root = tmpdir()) {
  const user = userInfo();
  // Short on purpose: tools are installed below this folder, and Windows starts no program from a path over 259 characters.
  const identity = user.uid >= 0 ? String(user.uid) : createHash('sha256').update(user.homedir).digest('hex').slice(0, 12);
  return namespaceRoot(root, identity);
}

/** Linux maintenance may observe another explicit UID without changing its identity. */
export function getHappierTempRootForUid(root, ownerUid) {
  if (!Number.isSafeInteger(ownerUid) || ownerUid < 0) throw new Error('Temporary root owner UID unavailable');
  return namespaceRoot(root, String(ownerUid));
}

export function isHappierTempRootForUid(directory, ownerUid) {
  return basename(directory) === namespaceName(String(ownerUid));
}

export function getHappierTempDirOwnerPath(directory) { return `${directory}.owner.json`; }

export function removeHappierTempDir(directory) {
  rmSync(directory, { recursive: true, force: true });
  rmSync(getHappierTempDirOwnerPath(directory), { force: true });
  forgetProcessDirectory(directory);
}

export async function removeHappierTempDirAsync(directory) {
  await rm(directory, { recursive: true, force: true });
  await rm(getHappierTempDirOwnerPath(directory), { force: true });
  forgetProcessDirectory(directory);
}

const processDirectories = new Set();

function forgetProcessDirectory(directory) {
  if (processDirectories.delete(directory) && processDirectories.size === 0) {
    process.off('exit', removeProcessDirectories);
  }
}

export function reportTempDirCleanupFailure(error) {
  process.stderr.write(`[happier] Temporary directory cleanup failed (${error?.code ?? 'unknown'})\n`);
}

function removeProcessDirectories() {
  for (const directory of processDirectories) {
    try { removeHappierTempDir(directory); }
    catch (error) { reportTempDirCleanupFailure(error); }
  }
}

function reapAbandonedPurposeDirectories(parent, purpose) {
  for (const entry of readdirSync(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(`${purpose}-`)) continue;
    const directory = join(parent, entry.name);
    const owner = readHappierTempDirOwnerForDirectory(directory);
    if (owner?.purpose !== purpose || readHappierTempDirOwnerLiveness(owner) !== 'gone') continue;
    try { removeHappierTempDir(directory); }
    catch (error) { reportTempDirCleanupFailure(error); }
  }
}

export function createHappierTempDir({ purpose, root, lifetime }, { platform = process.platform, windowsAcl } = {}) {
  validateHappierTempDirPurpose(purpose);
  if (platform === 'win32' && !windowsAcl) throw new Error('Happier temporary root requires Windows ACL protection');
  let parent = getHappierTempRoot(root);
  const createdParent = mkdirSync(parent, { recursive: true, mode: 0o700 }) !== undefined;
  // A caller-supplied parent may only become resolvable after recursive mkdir.
  parent = getHappierTempRoot(root);
  try {
    const info = lstatSync(parent);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Happier temporary root must be a directory');
    if (windowsAcl) {
      if (createdParent) windowsAcl.applyAndVerify({ path: parent, kind: 'directory' });
      else windowsAcl.verify({ path: parent, kind: 'directory' });
    } else {
      if (info.uid !== userInfo().uid) throw new Error('Happier temporary root belongs to another user');
      chmodSync(parent, 0o700);
    }
  } catch (error) {
    if (createdParent) rmSync(parent, { recursive: true, force: true });
    throw error;
  }
  if (lifetime === 'process') reapAbandonedPurposeDirectories(parent, purpose);
  const directory = mkdtempSync(join(parent, `${purpose}-`));
  try {
    if (windowsAcl) windowsAcl.applyAndVerify({ path: directory, kind: 'directory' });
    else chmodSync(directory, 0o700);
    const owner = { v: 1, purpose, pid: process.pid, processInstanceFingerprint: readProcessInstanceFingerprintSync(process.pid),
      pidNamespace: readPidNamespace() };
    // The marker lies in the protected root and takes its Windows access rules from there.
    writeExclusiveSecureFileSync(getHappierTempDirOwnerPath(directory), JSON.stringify(owner));
    if (lifetime === 'process') {
      if (processDirectories.size === 0) process.once('exit', removeProcessDirectories);
      processDirectories.add(directory);
    }
    return directory;
  } catch (error) {
    removeHappierTempDir(directory);
    throw error;
  }
}

export function readHappierTempDirOwner(directory) {
  try {
    const path = getHappierTempDirOwnerPath(directory);
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink()) return null;
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (!value || typeof value !== 'object' || value.v !== 1 || typeof value.purpose !== 'string'
      || typeof value.pid !== 'number' || !Number.isSafeInteger(value.pid) || value.pid <= 0
      || !(value.processInstanceFingerprint === null
        || (typeof value.processInstanceFingerprint === 'string' && value.processInstanceFingerprint.trim().length > 0))) return null;
    validateHappierTempDirPurpose(value.purpose);
    return { v: 1, purpose: value.purpose, pid: value.pid, processInstanceFingerprint: value.processInstanceFingerprint,
      ...(typeof value.pidNamespace === 'string' ? { pidNamespace: value.pidNamespace } : {}) };
  } catch { return null; }
}

export function readHappierTempDirOwnerForDirectory(directory, ownerUid) {
  const owner = readHappierTempDirOwner(directory);
  if (!owner || !basename(directory).startsWith(`${owner.purpose}-`)
    // Trash's no-overwrite Put back beside it retains the generated name and
    // appends this suffix; it does not create a new process-ownership witness.
    || !/^[a-zA-Z0-9]{6}(?: \(restored\))*$/u.test(basename(directory).slice(owner.purpose.length + 1))) return null;
  const parent = dirname(directory);
  try {
    const expected = ownerUid === undefined ? getHappierTempRoot(dirname(parent)) : getHappierTempRootForUid(dirname(parent), ownerUid);
    return parent === expected ? owner : null;
  } catch { return null; }
}

/** Capture before removal; cleanup grants no directory-removal authority. */
export function prepareHappierTempDirOwnerCleanup(directory, ownerUid, retainMarker) {
  const nothing = async () => {};
  const marker = getHappierTempDirOwnerPath(directory);
  const owner = readHappierTempDirOwnerForDirectory(directory, ownerUid);
  if (!owner) return nothing;
  let identity;
  try {
    identity = lstatSync(marker, { bigint: true });
    if (!identity.isFile() || identity.isSymbolicLink()
      || JSON.stringify(readHappierTempDirOwner(directory)) !== JSON.stringify(owner)) return nothing;
  } catch { return nothing; }
  return async () => {
    try { await lstat(directory); return; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    try {
      const current = await lstat(marker, { bigint: true });
      if (!current.isFile() || current.isSymbolicLink() || current.dev !== identity.dev || current.ino !== identity.ino
        || JSON.stringify(readHappierTempDirOwner(directory)) !== JSON.stringify(owner)) return;
      if (retainMarker) await retainMarker(marker, { dev: String(current.dev), ino: String(current.ino) });
      else await unlink(marker);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  };
}

export function readHappierTempDirOwnerLiveness(owner) {
  if (!owner.processInstanceFingerprint) return 'unknown';
  // A sandbox cannot see the host's processes. Its missing PID proves nothing about an owner outside it.
  if (owner.pidNamespace && owner.pidNamespace !== readPidNamespace()) return 'unknown';
  // Asked first: off Linux, reading the start time runs another program for each owner.
  try { process.kill(owner.pid, 0); }
  catch (error) { if (error && typeof error === 'object' && error.code === 'ESRCH') return 'gone'; }
  const fingerprint = readProcessInstanceFingerprintSync(owner.pid, { expectedFingerprint: owner.processInstanceFingerprint });
  if (fingerprint !== null) return fingerprint === owner.processInstanceFingerprint ? 'alive' : 'gone';
  return 'unknown';
}
