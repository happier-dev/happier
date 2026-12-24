import { spawn } from 'node:child_process';
import { lstatSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeOwnedDirectorySync } from '../../../apps/stack/scripts/utils/fs/fs.mjs';

// The folder's name says which process made it: `<prefix>p<process number, base 36>_<random>`.
const OWNER = /p([0-9a-z]+)_[A-Za-z0-9]{6}$/u;
const HOUR = 3_600_000;
const roots = new Set();

/** Removes, in the background, the folders of processes that ended by a signal and could not tidy up. */
function sweepAbandoned(parent) {
  const abandoned = readdirSync(parent).filter(name => {
    const pid = parseInt(OWNER.exec(name)?.[1], 36);
    if (!pid) return false;
    try { process.kill(pid, 0); return false; }
    catch (error) { if (error.code !== 'ESRCH') return false; }
    // A process that the test left behind may still end by itself.
    const stat = lstatSync(join(parent, name), { throwIfNoEntry: false });
    return stat?.isDirectory() && stat.uid === (process.getuid?.() ?? stat.uid) && Date.now() - stat.mtimeMs > HOUR;
  }).slice(0, 1000).map(name => join(parent, name));
  if (!abandoned.length || process.platform === 'win32') return;
  spawn('/bin/sh', ['-c', 'chmod -R u+rwX "$@" 2>/dev/null; exec rm -rf -- "$@"', 'sweep', ...abandoned], { detached: true, stdio: 'ignore' })
    .on('error', () => {}).unref();
}

function cleanupOnExit() {
  for (const root of roots) {
    try { removeOwnedDirectorySync(root); } catch { /* Something still writes there. A later run sweeps it. */ }
  }
}

export function createTestTempDirectory(prefix, parentDirectory = tmpdir()) {
  if (!roots.size) {
    process.once('exit', cleanupOnExit);
    // Test workers have their run's Home; the run itself swept already.
    if (!process.env.HAPPIER_TEST_HOME_ROOT) sweepAbandoned(parentDirectory);
  }
  const root = mkdtempSync(join(parentDirectory, `${prefix}p${process.pid.toString(36)}_`));
  roots.add(root);
  return {
    root,
    cleanup() {
      removeOwnedDirectorySync(root);
      roots.delete(root);
      if (!roots.size) process.off('exit', cleanupOnExit);
    },
  };
}
