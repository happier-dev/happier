import { chmodSync, closeSync, fsyncSync, openSync, rmSync, writeFileSync } from 'node:fs';

/** Creates an exclusive private file. Windows callers supply their ACL owner. */
export function writeExclusiveSecureFileSync(path, contents, windowsAcl) {
  let descriptor;
  let created = false;
  try {
    descriptor = openSync(path, 'wx', 0o600);
    created = true;
    if (windowsAcl) windowsAcl.applyAndVerify({ path, kind: 'file' });
    else chmodSync(path, 0o600);
    writeFileSync(descriptor, contents, { encoding: 'utf8' });
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    if (windowsAcl) windowsAcl.verify({ path, kind: 'file' });
  } catch (error) {
    if (descriptor !== undefined) {
      try { closeSync(descriptor); } catch { /* Preserve the protection/write failure. */ }
    }
    if (created) rmSync(path, { force: true });
    throw error;
  }
}
